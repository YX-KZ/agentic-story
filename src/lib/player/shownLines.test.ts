import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

vi.mock("$lib/bridge", () => ({
  storeDialogue: vi.fn(async () => 0),
}));

import { storeDialogue } from "$lib/bridge";
import type { AttributedEntry } from "$lib/dialoguePrompt";
import { createShownLines, type ShownLinesCtx } from "./shownLines";

/** A scene the test can change under the helper's feet. */
function makeScene() {
  const scene = {
    sessionId: "mem-session" as string | null,
    writeEnabled: true,
    room: ["guide", "vendor"],
    history: [] as AttributedEntry[],
    participants: new Set<string>(),
  };
  const names: Record<string, string> = { guide: "Mara", vendor: "Tobin" };
  const ctx: ShownLinesCtx = {
    getMemorySessionId: () => scene.sessionId,
    memoryWriteEnabled: () => scene.writeEnabled,
    listWitnesses: (speaker) => [...new Set(["player", ...(speaker ? [speaker] : []), ...scene.room])],
    markParticipants: (witnesses) => {
      for (const w of witnesses) if (w !== "player") scene.participants.add(w);
    },
    getAddressableSlots: () => scene.room,
    resolveToCharacterDisplayName: (s) => names[s] ?? s,
    pushConversationHistory: (entry) => {
      scene.history.push(entry);
    },
  };
  return { scene, shown: createShownLines(ctx) };
}

const calls = () => vi.mocked(storeDialogue).mock.calls;

beforeEach(() => {
  vi.mocked(storeDialogue).mockReset().mockResolvedValue(0);
});

describe("commitCharacterLine", () => {
  it("makes both records at once: the Recent Exchanges entry and the memory frame", () => {
    const { scene, shown } = makeScene();
    expect(
      shown.commitCharacterLine({
        speaker: "guide",
        text: "Welcome in.",
        beat: "Welcome the visitor.",
        internal: "Another one.",
        expression: "warm",
      })
    ).toBe(true);

    expect(scene.history).toEqual([
      {
        role: "assistant",
        content: "Welcome in.",
        speaker: "guide",
        addressee: "player",
        internal: "Another one.",
        witnessSlots: ["guide", "vendor"],
      },
    ]);
    expect(calls()).toEqual([
      [
        "mem-session",
        {
          type: "Exact",
          speaker: "Mara", // the display name, never the slot
          text: "Welcome in.",
          beat: "Welcome the visitor.",
          internal: "Another one.",
          expression: "warm",
          addressee: "player",
        },
        ["player", "guide", "vendor"], // store ids
      ],
    ]);
    expect([...scene.participants].sort()).toEqual(["guide", "vendor"]);
  });

  it("resolves a character addressee to their name in memory and keeps the slot in history", () => {
    const { scene, shown } = makeScene();
    shown.commitCharacterLine({ speaker: "vendor", text: "Leave me out of this.", addressee: "guide" });
    expect(scene.history[0]).toMatchObject({ speaker: "vendor", addressee: "guide" });
    expect(calls()[0][1]).toMatchObject({ speaker: "Tobin", addressee: "Mara" });
  });

  it("records an empty line nowhere", () => {
    const { scene, shown } = makeScene();
    expect(shown.commitCharacterLine({ speaker: "guide", text: "   " })).toBe(false);
    expect(scene.history).toHaveLength(0);
    expect(storeDialogue).not.toHaveBeenCalled();
  });

  it("with the scene opted out: Recent Exchanges yes, memory no, nobody counted as a participant", () => {
    const { scene, shown } = makeScene();
    scene.writeEnabled = false;
    shown.commitCharacterLine({ speaker: "guide", text: "You were eight years old." });
    expect(scene.history).toHaveLength(1);
    expect(storeDialogue).not.toHaveBeenCalled();
    expect(scene.participants.size).toBe(0);
  });

  it("writes nothing to memory without an open session, and still keeps the history", () => {
    const { scene, shown } = makeScene();
    scene.sessionId = null;
    shown.commitCharacterLine({ speaker: "guide", text: "Hello." });
    expect(scene.history).toHaveLength(1);
    expect(storeDialogue).not.toHaveBeenCalled();
  });
});

describe("stampScene — a line belongs to the scene it was said in", () => {
  it("a stamped flashback line stays out of memory even after the story reaches a normal scene", () => {
    const { scene, shown } = makeScene();
    scene.writeEnabled = false; // # no_memory: true on the flashback knot
    const stamp = shown.stampScene("guide");
    // The walk moves on before the line generates and is shown.
    scene.writeEnabled = true;
    scene.room = [];

    shown.commitCharacterLine({ speaker: "guide", text: "The fire took everything.", stamp });

    expect(storeDialogue).not.toHaveBeenCalled();
    // Recent Exchanges is scoped to who was present THEN.
    expect(scene.history[0].witnessSlots).toEqual(["guide", "vendor"]);
  });

  it("a stamped normal line is stored with its own room after the story reaches an opted-out scene", () => {
    const { scene, shown } = makeScene();
    const stamp = shown.stampScene("guide");
    scene.writeEnabled = false;
    scene.room = [];

    shown.commitCharacterLine({ speaker: "guide", text: "Rows of ledgers.", stamp });

    expect(calls()).toHaveLength(1);
    expect(calls()[0][2]).toEqual(["player", "guide", "vendor"]);
  });

  it("stamping counts nobody as a participant — only a write does", () => {
    const { scene, shown } = makeScene();
    shown.stampScene("guide");
    expect(scene.participants.size).toBe(0);
  });

  it("a stamp is a snapshot: later changes to the cast do not reach it", () => {
    const { scene, shown } = makeScene();
    const stamp = shown.stampScene("guide");
    scene.room.push("stranger");
    expect(stamp.witnessSlots).toEqual(["guide", "vendor"]);
    expect(stamp.witnesses).toEqual(["player", "guide", "vendor"]);
  });
});

describe("commitPlayerLine", () => {
  it("records a typed line with how it was entered and who it was said to", () => {
    const { scene, shown } = makeScene();
    shown.commitPlayerLine({ text: "tell me a secret", inputMode: "keyboard", addressee: "guide" });
    expect(scene.history).toEqual([
      { role: "user", content: "tell me a secret", addressee: "guide", witnessSlots: ["guide", "vendor"] },
    ]);
    expect(calls()[0].slice(1)).toEqual([
      { type: "PlayerInput", text: "tell me a secret", inputMode: "keyboard", addressee: "Mara" },
      ["player", "guide", "vendor"],
    ]);
  });

  it("tags a choice in both records so it can read back as an action", () => {
    const { scene, shown } = makeScene();
    shown.commitPlayerLine({ text: "Return to hub", inputMode: "choice", addressee: "guide" });
    expect(scene.history[0]).toMatchObject({ inputMode: "choice" });
    expect(calls()[0][1]).toMatchObject({ type: "PlayerInput", inputMode: "choice" });
  });

  it("can word Recent Exchanges differently from what is remembered (a monologue interjection)", () => {
    const { scene, shown } = makeScene();
    shown.commitPlayerLine({
      text: "why?",
      inputMode: "keyboard",
      addressee: "guide",
      historyContent: "[Interjection during monologue]: why?",
    });
    expect(scene.history[0].content).toBe("[Interjection during monologue]: why?");
    expect(calls()[0][1]).toMatchObject({ text: "why?" });
  });

  it("history: false remembers the line without carrying it into Recent Exchanges (the hard-cut line)", () => {
    const { scene, shown } = makeScene();
    shown.commitPlayerLine({ text: "let's do downward dog", inputMode: "keyboard", addressee: "guide", history: false });
    expect(scene.history).toHaveLength(0);
    expect(calls()).toHaveLength(1);
  });

  it("a line with no addressee is stored without one", () => {
    const { shown } = makeScene();
    shown.commitPlayerLine({ text: "Leave", inputMode: "choice" });
    expect(calls()[0][1]).toEqual({ type: "PlayerInput", text: "Leave", inputMode: "choice", addressee: undefined });
  });
});

describe("a failed write never breaks play", () => {
  it("swallows the rejection (the Rust side reports it in the Transparency Pane)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(storeDialogue).mockRejectedValue(new Error("disk full"));
    const { shown } = makeScene();
    expect(() => shown.commitCharacterLine({ speaker: "guide", text: "Hello." })).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

// ── The seam itself ─────────────────────────────────────────────────────────
// Every spoken line goes through this module. A second caller of
// storeDialogue is a second place where "shown" and "stored" can drift apart
// (the bug class this module closed: monologues stored nothing, quoted prose
// stored nothing, replies were stored after being cut off).

describe("storeDialogue has exactly one caller", () => {
  function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
      else if (/\.(ts|svelte)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(path);
    }
    return out;
  }

  it("only $lib/player/shownLines calls it; bridge.ts only defines it", () => {
    const root = join(process.cwd(), "src");
    const callers = sourceFiles(root)
      .filter((path) => /\bstoreDialogue\s*\(/.test(readFileSync(path, "utf8")))
      .map((path) => relative(root, path).split("\\").join("/"))
      .sort();
    expect(callers).toEqual(["lib/bridge.ts", "lib/player/shownLines.ts"]);
  });
});
