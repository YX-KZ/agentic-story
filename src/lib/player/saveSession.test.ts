import { beforeEach, describe, expect, it, vi } from "vitest";

// A slot write awaits two lookups (model name, app version) before it reaches
// the backend, so the story can hit END or a `# death:` while a save captured
// at the previous settle is still in flight. whenWritesSettle() is the
// barrier END/death bookkeeping waits on.

const ops: string[] = [];
let releaseStatus: () => void = () => {};
let failWrite = false;

vi.mock("$lib/bridge", () => ({
  getLlmStatus: () =>
    new Promise((resolve) => {
      releaseStatus = () => resolve({ model_name: "m" });
    }),
  saveSnapshot: async (_story: string, slot: string) => {
    ops.push(`save_snapshot:${slot}`);
    if (failWrite) throw new Error("disk full");
    return { slot };
  },
}));
vi.mock("$lib/save/saveVersions", () => ({ readAppVersion: async () => "0.0.0" }));
vi.mock("$lib/stores/transparencyStore", () => ({ addLogEntry: () => {} }));

import { createSaveSession } from "./saveSession";

let persistentMedia = false;

function session() {
  return createSaveSession({
    getPersistentMedia: () => persistentMedia,
    getStoryId: () => "s",
    getCharacterSelections: () => ({}),
    getPrimaryCharacterId: () => null,
    saveEngineState: () => "{}",
    getCurrentKnot: () => "k",
    getConversationHistory: () => [],
    snapshotInkTimers: () => [],
    getCurrentImage: () => null,
    getMemorySessionId: () => null,
    getPlaytimeSeconds: () => 0,
    getNParallel: () => null,
    getConversationState: () => null,
    getPresentationState: () => ({}) as never,
    getHudState: () => [],
    getSaveVersions: () => null,
    isQuiescent: () => true,
  });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  ops.length = 0;
  failWrite = false;
  persistentMedia = false;
});

describe("saveSession: media persistence mode", () => {
  async function autosave(s: ReturnType<typeof session>): Promise<void> {
    const done = s.maybeAutosave("settle");
    releaseStatus();
    await done;
  }

  it("records the live mode in the snapshot", () => {
    const s = session();
    expect(s.captureSnapshot()?.media?.persistent).toBe(false);
    persistentMedia = true;
    expect(s.captureSnapshot()?.media?.persistent).toBe(true);
  });

  // A HUD action knot can call ~ media() with # media_persistent: set. The
  // mode changes, then the action's Ink state is rolled back, so the Ink
  // state alone would call the next autosave a duplicate.
  it("autosaves again when only the mode changed", async () => {
    const s = session();
    await autosave(s);
    await autosave(s);
    expect(ops).toEqual(["save_snapshot:autosave"]); // unchanged: skipped
    persistentMedia = true;
    await autosave(s);
    expect(ops).toEqual(["save_snapshot:autosave", "save_snapshot:autosave"]);
  });

  it("an older save with no such field primes the dedupe as mode off", async () => {
    const s = session();
    const snapshot = s.captureSnapshot()!;
    delete (snapshot.media as { persistent?: boolean }).persistent;
    s.primeAutosaveDedupe(snapshot);
    await autosave(s);
    expect(ops).toEqual([]);
  });
});

describe("saveSession.whenWritesSettle", () => {
  it("resolves at once with nothing in flight", async () => {
    await expect(session().whenWritesSettle()).resolves.toBeUndefined();
  });

  it("waits for an in-flight autosave to reach the backend", async () => {
    const s = session();
    void s.maybeAutosave("settle");
    let settled = false;
    void s.whenWritesSettle().then(() => {
      settled = true;
      ops.push("barrier");
    });
    await tick();
    expect(settled).toBe(false); // the write is still waiting on getLlmStatus
    releaseStatus();
    await tick();
    await tick();
    expect(ops).toEqual(["save_snapshot:autosave", "barrier"]);
  });

  it("settles after a write that fails, without rejecting", async () => {
    failWrite = true;
    const s = session();
    void s.maybeAutosave("settle");
    const barrier = s.whenWritesSettle();
    releaseStatus();
    await expect(barrier).resolves.toBeUndefined();
    expect(ops).toEqual(["save_snapshot:autosave"]);
  });
});
