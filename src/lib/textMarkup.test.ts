import { describe, expect, it } from "vitest";
import {
  tokenize,
  resolveStyleMap,
  foldStyles,
  resolvedRawLength,
  balanceStyledSlice,
  balanceStyledPages,
  isValidHex,
  normalizeHex,
  type Span,
} from "./textMarkup";
import { paginateText } from "./storyPlayerHelpers";

const builtins = resolveStyleMap(null);

/** Visible text must always round-trip regardless of markup. */
const plain = (spans: Span[]) => spans.map((s) => s.text).join("");
const spanFor = (spans: Span[], text: string) => spans.find((s) => s.text === text);
const folded = (spans: Span[], text: string) => foldStyles(spanFor(spans, text)!.styles);

describe("tokenize — built-in voices", () => {
  it("plain text → one unstyled span", () => {
    expect(tokenize("Hello world", builtins)).toEqual([
      { text: "Hello world", styles: [] },
    ]);
  });

  it("!! … !! yells (size lg, bold) — appearance only, no speed", () => {
    const spans = tokenize("Run !!GET DOWN!! now", builtins);
    expect(plain(spans)).toBe("Run GET DOWN now");
    expect(folded(spans, "GET DOWN")).toMatchObject({ size: "lg", bold: true });
    expect(folded(spans, "GET DOWN").speed).toBeUndefined();
    expect(folded(spans, "Run ")).toEqual({});
  });

  it("(( … )) whispers (size sm, italic, float) — appearance only, no speed", () => {
    const spans = tokenize("She said ((please don't)) softly", builtins);
    expect(plain(spans)).toBe("She said please don't softly");
    expect(folded(spans, "please don't")).toMatchObject({
      size: "sm",
      italic: true,
      float: true,
    });
    // Built-in voices must NOT drive reveal speed (LLM-emitted; speed is author-only).
    expect(folded(spans, "please don't").speed).toBeUndefined();
  });

  it("[[ … ]] marks a key term (highlight color + bold)", () => {
    const spans = tokenize("Take the [[Sunblade]] now", builtins);
    expect(plain(spans)).toBe("Take the Sunblade now");
    expect(folded(spans, "Sunblade")).toMatchObject({ color: "ffd700", bold: true });
  });
});

describe("tokenize — custom styles", () => {
  it("@name@ … @@ applies a declared custom style", () => {
    const map = resolveStyleMap({ ghost: { color: "88ccff", italic: true } });
    const spans = tokenize("A @ghost@chill@@ in the air", map);
    expect(plain(spans)).toBe("A chill in the air");
    expect(folded(spans, "chill")).toMatchObject({ color: "88ccff", italic: true });
  });

  it("an UNDECLARED @name@ renders literally", () => {
    const spans = tokenize("A @bogus@x@@ here", builtins);
    expect(plain(spans)).toBe("A @bogus@x@@ here");
    expect(spans.every((s) => s.styles.length === 0)).toBe(true);
  });
});

describe("tokenize — nesting", () => {
  it("nests different-delimiter spans (key inside yell)", () => {
    const spans = tokenize("!!GET the [[Sunblade]]!!", builtins);
    expect(plain(spans)).toBe("GET the Sunblade");
    // Inner span carries both styles: yell's size + key's color, both bold.
    expect(folded(spans, "Sunblade")).toMatchObject({ size: "lg", color: "ffd700", bold: true });
    expect(folded(spans, "GET the ")).toMatchObject({ size: "lg", bold: true });
  });
});

describe("tokenize — flanking rule keeps punctuation literal", () => {
  it("double-exclamation punctuation is not a yell (space after !!)", () => {
    const spans = tokenize("Wow!! That was close!", builtins);
    expect(spans).toEqual([{ text: "Wow!! That was close!", styles: [] }]);
  });

  it("a single-paren aside is literal", () => {
    const spans = tokenize("I saw (a cat) there", builtins);
    expect(plain(spans)).toBe("I saw (a cat) there");
    expect(spans.every((s) => s.styles.length === 0)).toBe(true);
  });

  it("single square brackets are literal", () => {
    const spans = tokenize("Press [x] to continue", builtins);
    expect(spans).toEqual([{ text: "Press [x] to continue", styles: [] }]);
  });

  it("a closer with a space just inside does not close (hug your text)", () => {
    // No valid closer for "[[" → the opener stays literal.
    const spans = tokenize("the [[Sunblade ]] there", builtins);
    expect(plain(spans)).toBe("the [[Sunblade ]] there");
  });
});

describe("tokenize — incomplete markup (streaming)", () => {
  it("an unclosed opener renders literally mid-stream", () => {
    expect(tokenize("!!GET ON", builtins)).toEqual([{ text: "!!GET ON", styles: [] }]);
  });

  it("the same line styles once the closer arrives", () => {
    const spans = tokenize("!!GET ON THE GROUND!!", builtins);
    expect(plain(spans)).toBe("GET ON THE GROUND");
    expect(folded(spans, "GET ON THE GROUND")).toMatchObject({ bold: true });
  });
});

describe("resolvedRawLength — read-ahead hold during streaming", () => {
  const map = resolveStyleMap({ ghost: { color: "88ccff" } });
  const held = (text: string) => text.slice(0, resolvedRawLength(text, map));

  it("holds a trailing unclosed [[ until it resolves", () => {
    expect(held("take the [[Sunb")).toBe("take the ");
    // Rendering the held prefix shows no raw brackets.
    expect(plain(tokenize(held("take the [[Sunb"), map))).toBe("take the ");
  });

  it("holds a trailing unclosed ((", () => {
    expect(held("a ((soft")).toBe("a ");
  });

  it("holds a custom @name@ being typed and an opened-but-unclosed one", () => {
    expect(held("hello @gho")).toBe("hello ");
    expect(held("hello @ghost@a chill")).toBe("hello ");
  });

  it("holds a trailing partial delimiter ([ or ()", () => {
    expect(held("danger [")).toBe("danger ");
    expect(held("aside (")).toBe("aside ");
  });

  it("does NOT hold fully-resolved text", () => {
    expect(held("take the [[Sunblade]] now")).toBe("take the [[Sunblade]] now");
    expect(held("a ((soft)) word")).toBe("a ((soft)) word");
  });

  it("does NOT hold !! (excluded) or ordinary punctuation", () => {
    expect(held("Wow!! that was close")).toBe("Wow!! that was close");
    expect(held("plain text")).toBe("plain text");
    expect(held("")).toBe("");
  });

  it("holds only the dangling tail, keeping earlier resolved spans", () => {
    expect(held("take [[the sword]] then [[Sun")).toBe("take [[the sword]] then ");
  });
});

describe("resolveStyleMap", () => {
  it("always provides the built-in voices", () => {
    const map = resolveStyleMap(null);
    expect(Object.keys(map)).toEqual(expect.arrayContaining(["normal", "yell", "whisper", "key"]));
    expect(map.key).toMatchObject({ color: "ffd700", bold: true });
  });

  it("re-skins a built-in by reserved name, keeping unspecified defaults", () => {
    const map = resolveStyleMap({ yell: { color: "ff0000" } });
    expect(map.yell).toMatchObject({ size: "lg", bold: true, color: "ff0000" });
  });

  it("built-in voices carry no speed (speed is author-only)", () => {
    const map = resolveStyleMap(null);
    expect(map.yell.speed).toBeUndefined();
    expect(map.whisper.speed).toBeUndefined();
  });

  it("keeps a valid author-declared speed on a custom style", () => {
    const map = resolveStyleMap({ dramatic: { speed: "slow", italic: true } });
    expect(map.dramatic).toMatchObject({ speed: "slow", italic: true });
  });

  it("drops invalid hex / size / font / speed", () => {
    const map = resolveStyleMap({
      bad: { color: "notacolor", size: "huge" as never, font: "papyrus" as never, speed: "warp" as never, bold: true },
    });
    expect(map.bad).toEqual({ bold: true });
  });

  it("normalizes 3-digit and #-prefixed hex", () => {
    const map = resolveStyleMap({ a: { color: "#FFF" }, b: { color: "ffd700" } });
    expect(map.a.color).toBe("ffffff");
    expect(map.b.color).toBe("ffd700");
  });
});

describe("hex helpers", () => {
  it("isValidHex accepts 3/6 digits with optional #", () => {
    expect(isValidHex("ffd700")).toBe(true);
    expect(isValidHex("#ffd700")).toBe(true);
    expect(isValidHex("fff")).toBe(true);
    expect(isValidHex("12345")).toBe(false);
    expect(isValidHex("nothex")).toBe(false);
  });

  it("normalizeHex returns 6-digit lowercase or null", () => {
    expect(normalizeHex("#ABC")).toBe("aabbcc");
    expect(normalizeHex("FFD700")).toBe("ffd700");
    expect(normalizeHex("xyz")).toBeNull();
  });
});

describe("balanceStyledSlice — style-balancing a window of the full text", () => {
  const full = "He roared !!GET ON THE GROUND!! right now";

  it("appends the closer when the window ends mid-span (typewriter lookahead)", () => {
    // Window ends after "GET" — the yell is known to close later in `full`.
    const out = balanceStyledSlice(full, 0, full.indexOf(" ON"), builtins);
    expect(out).toBe("He roared !!GET!!");
    const spans = tokenize(out, builtins);
    expect(folded(spans, "GET")).toMatchObject({ size: "lg", bold: true });
  });

  it("prepends the opener when the window starts mid-span", () => {
    const out = balanceStyledSlice(full, full.indexOf("THE"), full.length, builtins);
    expect(out).toBe("!!THE GROUND!! right now");
    expect(folded(tokenize(out, builtins), "THE GROUND")).toMatchObject({ size: "lg", bold: true });
  });

  it("injects inside edge whitespace so delimiters keep hugging text", () => {
    // Window ends on the space after "ON" — the closer goes before it.
    const end = full.indexOf(" THE") + 1;
    const out = balanceStyledSlice(full, 0, end, builtins);
    expect(out).toBe("He roared !!GET ON!! ");
    expect(folded(tokenize(out, builtins), "GET ON")).toMatchObject({ size: "lg", bold: true });
  });

  it("reopens custom @name@ spans with their named opener", () => {
    const map = resolveStyleMap({ ghost: { color: "88ccff", italic: true } });
    const text = "a @ghost@cold wind rising@@ outside";
    const cut = text.indexOf(" rising");
    expect(balanceStyledSlice(text, 0, cut, map)).toBe("a @ghost@cold wind@@");
    expect(balanceStyledSlice(text, cut + 1, text.length, map)).toBe("@ghost@rising@@ outside");
  });

  it("balances nested spans (inner closers first, outer openers first)", () => {
    const text = "!!TAKE [[THE SUNBLADE]] NOW!!";
    const cut = text.indexOf(" SUNBLADE");
    const left = balanceStyledSlice(text, 0, cut, builtins);
    const right = balanceStyledSlice(text, cut + 1, text.length, builtins);
    expect(left).toBe("!!TAKE [[THE]]!!");
    expect(right).toBe("!![[SUNBLADE]] NOW!!");
    expect(folded(tokenize(left, builtins), "THE")).toMatchObject({
      size: "lg",
      bold: true,
      color: "ffd700",
    });
    expect(folded(tokenize(right, builtins), "SUNBLADE")).toMatchObject({
      size: "lg",
      bold: true,
      color: "ffd700",
    });
  });

  it("leaves an opener literal when the full text never closes it", () => {
    const text = "Wow !!GET ON and nothing closes";
    expect(balanceStyledSlice(text, 0, 12, builtins)).toBe(text.slice(0, 12));
  });

  it("is the identity on the whole text and on unstyled text", () => {
    expect(balanceStyledSlice(full, 0, full.length, builtins)).toBe(full);
    expect(balanceStyledSlice("no markup here at all", 3, 12, builtins)).toBe("markup he");
  });
});

describe("balanceStyledPages — paginateText seams keep spans styled", () => {
  it("closes and reopens a span split across two pages", () => {
    const text = "He roared !!GET ON THE GROUND!! right now";
    const pages = ["He roared !!GET ON", "THE GROUND!! right now"]; // seam space dropped
    expect(balanceStyledPages(text, pages, builtins)).toEqual([
      "He roared !!GET ON!!",
      "!!THE GROUND!! right now",
    ]);
  });

  it("gives a middle page both an opener and a closer when a span crosses it whole", () => {
    const text = "say ((one two three four)) done";
    const pages = ["say ((one", "two three", "four)) done"];
    expect(balanceStyledPages(text, pages, builtins)).toEqual([
      "say ((one))",
      "((two three))",
      "((four)) done",
    ]);
  });

  it("balances real paginateText output (integration)", () => {
    // 10 chars per line, 10px per line, 1-line pages → forced mid-span seams.
    const measure = (s: string) => (s === "" ? 0 : Math.ceil(s.length / 10) * 10);
    const text = "shout !!ALL THE WAY DOWN THE HALL!! then stop";
    const rawPages = paginateText(text, measure, 10);
    expect(rawPages.length).toBeGreaterThan(2);
    const pages = balanceStyledPages(text, rawPages, builtins);
    // Every page tokenizes with NO leftover literal delimiters, and the yelled
    // words are styled on whichever page they landed.
    const yelled = "ALL THE WAY DOWN THE HALL".split(" ");
    for (const page of pages) {
      const spans = tokenize(page, builtins);
      expect(plain(spans)).not.toContain("!!");
      for (const s of spans) {
        const isYelled = s.text
          .split(/\s+/)
          .filter(Boolean)
          .every((w) => yelled.includes(w));
        if (s.text.trim() && isYelled && s.styles.length > 0) {
          expect(foldStyles(s.styles)).toMatchObject({ size: "lg", bold: true });
        }
      }
    }
    // Visible text still round-trips (delimiters aside, nothing lost).
    const visible = pages.map((p) => plain(tokenize(p, builtins))).join(" ");
    expect(visible.replace(/\s+/g, " ")).toBe("shout ALL THE WAY DOWN THE HALL then stop");
  });

  it("returns single-page input unchanged", () => {
    const pages = ["only page !!YELL!! here"];
    expect(balanceStyledPages("only page !!YELL!! here", pages, builtins)).toEqual(pages);
  });
});
