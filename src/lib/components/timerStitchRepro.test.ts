// Mounted repro/regression for the "divert to =stitch_with_underscore points
// to nowhere / null end-story" report (2026-07-13), extended 2026-07-19 with
// the staged-test router report ("removing the debug choices ends the story
// even though the timer IS the divert").
//
// What the investigations established:
//
//  1. `# timer_duration:` + `# timer_fail:` WITHOUT a `# timer:` tag never
//     arms a timer — StoryPlayer only creates one on `# timer:` (the name /
//     gate tag). The authored "timeout then divert" silently does nothing.
//  2. ANY timer with a divert destination — the passive gate
//     `# timer: N -> target` AND the named form + `# timer_fail:` — is a
//     pending autonomous exit: it acquires a keyed scene hold
//     (engine.acquireSceneHold) so a choice-less knot waits for the timer
//     instead of dying as a run-dry "null end-story". Holds are keyed per
//     timer id and released by TimerManager.onRetire however the timer dies.
//  3. Router repro, failure modes ON THE PRE-FIX CODE (2026-07-19): the
//     single-boolean gate hold + the mid-loop `isEnd = content.isEnd` latch
//     killed test02/test03 — a fired timer's blanket hold-release left a
//     window where the jump's first dry Continue() recorded a run-dry AND
//     latched isEnd=true before the destination's own # timer: tag was
//     processed; the first await in the wait-for-input conversation path
//     then flushed the story-end shutdown $effect, which stopped the live
//     timers and showed "The End" mid-scene. (test01 survived only because
//     its sticky max_exchanges:0 stitch corrects isEnd synchronously.)
//
// Test 1 pins the trap (settings tags alone arm nothing — if lint/runtime
// later warns, extend, don't delete). Test 2 drives the CORRECT authoring of
// the user's scene end-to-end in the real mounted component: authored line →
// 2s gate → generated beat in the underscore stitch (appended, same knot) →
// 3s gate → finish knot → The End. The router suite drives all three branches
// of the staged-test shape with real-model LLM latency; the named-form test
// pins the generalized hold (finding 2).

import { render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

// jsdom has no WebAudio; SoundPlayer.preloadBuiltins() must not sink the
// framework-init try/catch (that's where timerManager is created).
class FakeGain {
  gain = { value: 1 };
  connect() {}
}
class FakeAudioContext {
  destination = {};
  state = "running";
  createGain() {
    return new FakeGain();
  }
  decodeAudioData() {
    return Promise.reject(new Error("no audio in jsdom"));
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}
(globalThis as Record<string, unknown>).AudioContext = FakeAudioContext;

// ── Fixtures ─────────────────────────────────────────────────────────────────

// The user's original shape: timer SETTINGS tags but no `# timer:` tag.
const TRAP_INK = `
-> choose01

=== choose01 ===
# speaker: host
# max_exchanges: 0
# timer_duration: 3
# timer_fail: -> ed0_12
An authored room line.

+ [debug: finished] -> choose_finish

=ed0_12
# beat: tell the player something.

+ [debug: finished] -> choose_finish

=== choose_finish ===
Done.
-> END
`;

// The correct authoring of the same intent: passive gates.
const GATE_INK = `
-> choose01

=== choose01 ===
# speaker: host
# max_exchanges: 0
# timer: 2 -> ed0_12
An authored room line.

=ed0_12
# beat: tell the player something.
# timer: 3 -> choose_finish

=== choose_finish ===
Done.
-> END
`;

// The DIRECT-JUMP analog of GATE_INK (2026-07-24 report): the author wants
// the exact same "authored line → generated beat, appended" flow, but reaches
// the beat stitch with a plain `-> ed0_12` divert instead of a timer gate.
// Before the fix this needed a TAP: the divert stays inside one
// advanceAndCollect walk, so "An authored room line." was still sitting in the
// accumulatedText buffer when ed0_12's beat was hit — tripping the
// "prose precedes beat" tap even though the prose was a completed
// line in an EARLIER stitch. The timer path was already correct because it
// stacks + reruns advanceAndCollect (empty buffer). Fix: a beat reached by a
// divert from a sibling stitch (same knot) appends the prose and generates in
// the same walk — no tap.
const JUMP_INK = `
-> choose01

=== choose01 ===
# speaker: host
# max_exchanges: 0
An authored room line.
-> ed0_12

=ed0_12
# beat: tell the player something.

+ [continue] -> choose_finish

=== choose_finish ===
Done.
-> END
`;

// The staged-test router (2026-07-19 report): every knot's ONLY exit is a
// passive gate — the debug choice buttons are removed. This is the author's
// real shape on top of GATE_INK: a conditional router, # stat: tags, a
// beat+prose+gate knot header, a conversation stitch (# max_exchanges: 1),
// and 1s gates racing multi-second LLM generation. `lucky` is inlined so
// each branch is driven deterministically (the original used RANDOM(1,100));
// long exits are shortened (10s -> 4s, 60s -> 5s) to keep the suite fast.
const routerInk = (lucky: number) => `
VAR tests = 0
-> test_router

=== test_router ===
~ temp lucky_number = ${lucky}
{ lucky_number > 50:
    ->test01
- else:
    { lucky_number > 25:
        ->test02
    - else:
    -> test03
    }
}

=== test01 ===
# speaker: host
# max_exchanges: 0
# timer_visible: true
# stat: host, respect, +1
# timer: 1 -> ed01_2
!!HANDS OFF!!

=ed01_2
# speaker: host
# timer_visible: true
# beat: fill in
# timer: 4 -> test_finish

=== test02 ===
# speaker: host
# max_exchanges: 0
# beat: Ask the player to test their breath.
# timer: 1 -> ed02_1
!!HOLD IT!!
= ed02_1
# speaker: host
# max_exchanges: 1
# timer_visible: true
# stat: host, respect, +3
# beat: You just yelled "HOLD IT"  now follow up.
# timer: 5 -> test_finish

=== test03 ===
# speaker: host
# max_exchanges: 0
# stat: host, respect, +10
# timer: 1 -> ed03_1
!!HOLD IT!!

=ed03_1
# speaker: host
# max_exchanges: 10
# timer_visible: true
# timer: 5 -> test_finish
# beat: The player is holding a breath.

=== test_finish ===
~ tests = tests + 1
# timer_visible: false
-> stage_advance

=== stage_advance ===
All tests routed.
-> END
`;

let currentInk = TRAP_INK;
// Simulated llama latency for stream_completion. The default keeps the
// original fast-mock behavior; the router repro raises it to real-model
// seconds so short gates fire MID-generation like they do in the app.
let llmDelayMs = 40;
const invokeLog: string[] = [];
const warnings: string[] = [];

// Event registry so mocked invoke can emit llm-stream events back to bridge.ts
type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();
function emitEvent(name: string, payload: unknown) {
  for (const cb of eventListeners.get(name) ?? []) cb({ payload });
}

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: Listener) => {
    if (!eventListeners.has(name)) eventListeners.set(name, new Set());
    eventListeners.get(name)!.add(cb);
    return () => eventListeners.get(name)!.delete(cb);
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    invokeLog.push(cmd);
    switch (cmd) {
      case "get_story":
        return {
          id: "timer_repro",
          path: "/timer_repro",
          ink_path: "/timer_repro/timer_repro.ink",
          ink_content: currentInk,
          media: [],
          metadata: {
            title: "Timer Stitch Repro",
            description: null,
            author: null,
            version: null,
            agentic_ink_schema: null,
            schema_compatibility: { status: "supported", effective: "1.0" },
            tags: [],
            estimated_minutes: null,
            compatible_characters: [],
            content_warnings: [],
            direction: null,
            game_engine: null,
            llm_url: null,
            llm_sha256: null,
          },
        };
      case "get_character":
        return {
          id: "host",
          path: "/characters/host",
          definition_path: "/characters/host/host.toml",
          definition: { name: "Host", personality: "A friendly game-show host." },
          images: [],
        };
      case "get_current_settings":
        // Real-ish settings so initAgenticStoryAPI runs and timerManager exists.
        return { llm: { predictive_generation: true }, ui: undefined };
      case "ensure_dialogue_slots":
        return {
          dialogue_slot_base: 3,
          dialogue_slot_count: 1,
          n_parallel: 4,
          relaunched: false,
          max_character_slots: 4,
        };
      case "stream_completion": {
        // Simulate a fast LLM: one token, then done.
        const requestId = args?.requestId as string;
        setTimeout(() => {
          emitEvent("llm-stream-token", {
            requestId,
            token: "A generated character line.",
            tokenIndex: 0,
          });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: "A generated character line.",
            tokenCount: 5,
            durationMs: 40,
            timeToFirstTokenMs: 10,
          });
        }, llmDelayMs);
        return null;
      }
      case "simple_completion":
        return "ok";
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

import StoryPlayer from "./StoryPlayer.svelte";

const hasText = (container: HTMLElement, text: string) => () =>
  (container.textContent ?? "").includes(text);

describe("timer divert to same-knot underscore stitch (mounted)", () => {
  it("TRAP: # timer_duration/# timer_fail without # timer: never arms a timer", { timeout: 30000 }, async () => {
    currentInk = TRAP_INK;
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
      logs.push(a.map(String).join(" "));
    });

    const { container, unmount } = render(StoryPlayer, { storyId: "timer_repro", onExit: vi.fn() });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
    await waitFor(() => expect(hasText(container, "An authored room line.")()).toBe(true), {
      timeout: 10000,
    });

    // Give the supposed 3s timer time to fire. Nothing should happen: no
    // timer was ever created, so we still sit on the same choices.
    await new Promise((r) => setTimeout(r, 4500));

    expect(logs.some((l) => l.includes("Timer started from Ink"))).toBe(false);
    expect(hasText(container, "The End")()).toBe(false);
    expect(hasText(container, "debug: finished")()).toBe(true);

    logSpy.mockRestore();
    unmount();
  });

  it("GATE: # timer: N -> stitch_with_underscore holds, fires, appends the beat, then finishes", { timeout: 40000 }, async () => {
    currentInk = GATE_INK;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
      warnings.push(a.map(String).join(" "));
    });

    const { container, unmount } = render(StoryPlayer, {
      storyId: "timer_repro",
      characterId: "host",
      onExit: vi.fn(),
    });
    await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });

    // Authored line plays; the 2s gate holds the scene (no null end-story).
    await waitFor(() => expect(hasText(container, "An authored room line.")()).toBe(true), {
      timeout: 10000,
    });

    // Gate fires → jump to =ed0_12 → beat generates → line APPENDS under the
    // authored one (same-knot stitch continuation).
    await waitFor(() => expect(hasText(container, "A generated character line.")()).toBe(true), {
      timeout: 15000,
    });
    expect(hasText(container, "An authored room line.")()).toBe(true);

    // Second gate fires → choose_finish → Done → real END.
    await waitFor(() => expect(hasText(container, "Done.")()).toBe(true), { timeout: 15000 });

    const runDry = warnings.filter((w) => w.includes("ran out of content"));
    expect(runDry).toEqual([]);

    warnSpy.mockRestore();
    unmount();
  });
});

describe("plain divert into a same-knot beat stitch (mounted)", () => {
  it("JUMP: `-> =beat_stitch` appends the generated beat with NO tap", { timeout: 40000 }, async () => {
    currentInk = JUMP_INK;
    llmDelayMs = 40;
    warnings.length = 0;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
      warnings.push(a.map(String).join(" "));
    });

    const { container, unmount } = render(StoryPlayer, {
      storyId: "timer_repro",
      characterId: "host",
      onExit: vi.fn(),
    });
    try {
      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });

      // Authored line plays.
      await waitFor(() => expect(hasText(container, "An authored room line.")()).toBe(true), {
        timeout: 10000,
      });

      // Without ANY tap/click, the divert into =ed0_12's beat must generate and
      // APPEND under the authored line. (The whole point: no waitingForContinue
      // tap. The regression left the beat parked until the player tapped.)
      await waitFor(() => expect(hasText(container, "A generated character line.")()).toBe(true), {
        timeout: 15000,
      });
      // Same-knot stitch move → the authored line stays on screen (append).
      expect(hasText(container, "An authored room line.")()).toBe(true);

      // The `+ [continue]` choice then carries the scene to the end.
      await waitFor(
        () => expect(hasText(container, "continue")()).toBe(true),
        { timeout: 5000 }
      );

      const runDry = warnings.filter((w) => w.includes("ran out of content"));
      expect(runDry).toEqual([]);
    } finally {
      warnSpy.mockRestore();
      unmount();
    }
  });
});

describe("router of gate-only knots with real-model LLM latency (mounted)", () => {
  // Drives one router branch end-to-end: authored prose shows instantly, the
  // 1s gate diverts into the LLM stitch mid-generation, and the second gate
  // must carry the scene to stage_advance. The story must never die with the
  // "ran out of content" null end-story on the way.
  const runRouterBranch = async (lucky: number, authoredProse: string) => {
    currentInk = routerInk(lucky);
    llmDelayMs = 3000; // real-model seconds: the 1s gates fire mid-generation
    warnings.length = 0;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
      warnings.push(a.map(String).join(" "));
    });

    const { container, unmount } = render(StoryPlayer, {
      storyId: "timer_repro",
      characterId: "host",
      onExit: vi.fn(),
    });
    try {
      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });

      // The authored line prints immediately — no LLM in front of it.
      await waitFor(() => expect(hasText(container, authoredProse)()).toBe(true), {
        timeout: 10000,
      });

      // Gates chain the scene through the beat stitch to the finish knot.
      await waitFor(() => expect(hasText(container, "All tests routed.")()).toBe(true), {
        timeout: 20000,
      });

      const runDry = warnings.filter((w) => w.includes("ran out of content"));
      expect(runDry).toEqual([]);
    } finally {
      warnSpy.mockRestore();
      llmDelayMs = 40;
      unmount();
    }
  };

  // NOTE: `!!WORD!!` is shout delivery markup — the styling layer strips the
  // marks and renders a styled span, so assertions use the bare words.
  it("test01: prose gate -> beat stitch gate -> finish", { timeout: 40000 }, async () => {
    await runRouterBranch(75, "HANDS OFF");
  });

  it("test02: beat+prose header gate -> conversation stitch gate -> finish", { timeout: 40000 }, async () => {
    await runRouterBranch(30, "HOLD IT");
  });

  it("test03: stat+prose gate -> long-hold beat stitch gate -> finish", { timeout: 40000 }, async () => {
    await runRouterBranch(10, "HOLD IT");
  });
});

// Auto-advancing prose sequence (2026-09-25 report): prose-only sibling
// stitches chained by passive gates. From the SECOND gate on, the incoming
// line printed twice — once as a kept line, once live — because the stream
// helper stacked the walk's not-yet-shown currentText.
const PROSE_CHAIN_INK = `
-> win

=== win ===
# speaker: host
# timer: 1 -> win2
Line one.

=win2
# speaker: host
# timer: 1 -> win3
Line two.

=win3
# speaker: host
# timer: 1 -> done
Line three.

=== done ===
Finished.
-> END
`;

describe("same-knot prose chain via timer gates (mounted)", () => {
  it("shows every line exactly once while the stack builds", { timeout: 30000 }, async () => {
    currentInk = PROSE_CHAIN_INK;
    llmDelayMs = 40;
    const { container, unmount } = render(StoryPlayer, {
      storyId: "timer_repro",
      characterId: "host",
      onExit: vi.fn(),
    });
    // Visible dialogue only — the offscreen .measure-probe holds page text too.
    const count = (text: string) =>
      [...container.querySelectorAll(".dialogue:not(.measure-probe)")]
        .filter((el) => (el.textContent ?? "").includes(text)).length;
    try {
      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
      await waitFor(() => expect(count("Line three.")).toBeGreaterThan(0), { timeout: 15000 });
      // Let the stream settle before counting.
      await new Promise((r) => setTimeout(r, 300));
      expect(count("Line one.")).toBe(1);
      expect(count("Line two.")).toBe(1);
      expect(count("Line three.")).toBe(1);
      await waitFor(() => expect(count("Finished.")).toBe(1), { timeout: 10000 });
    } finally {
      unmount();
    }
  });
});

// The named form (`# timer: name` + `# timer_duration:` + `# timer_fail:`)
// as a choice-less knot's ONLY exit. Previously the documented trap — no
// hold, so the knot ran dry and ended the story before the timer fired.
// Generalized 2026-07-19: any timer with a divert destination
// holds the scene, so this now waits and diverts like a gate.
const NAMED_FAIL_INK = `
-> named01

=== named01 ===
# speaker: host
# max_exchanges: 0
# timer: breath_timer
# timer_duration: 2
# timer_fail: -> named_done
Hold your breath.

=== named_done ===
Made it.
-> END
`;

describe("named timer + timer_fail as sole exit (mounted)", () => {
  it("holds the choice-less knot open, then diverts on timeout", { timeout: 30000 }, async () => {
    currentInk = NAMED_FAIL_INK;
    llmDelayMs = 40;
    warnings.length = 0;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
      warnings.push(a.map(String).join(" "));
    });

    const { container, unmount } = render(StoryPlayer, {
      storyId: "timer_repro",
      characterId: "host",
      onExit: vi.fn(),
    });
    try {
      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });
      await waitFor(() => expect(hasText(container, "Hold your breath.")()).toBe(true), {
        timeout: 10000,
      });
      // The scene must WAIT here (no run-dry death), then the named timer's
      // fail divert lands in named_done.
      await waitFor(() => expect(hasText(container, "Made it.")()).toBe(true), {
        timeout: 15000,
      });
      const runDry = warnings.filter((w) => w.includes("ran out of content"));
      expect(runDry).toEqual([]);
    } finally {
      warnSpy.mockRestore();
      unmount();
    }
  });
});
