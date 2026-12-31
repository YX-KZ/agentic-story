// Mounted save/restore round-trip oracle.
//
// The engine-level oracle (src/lib/saveResume.test.ts) proves INK-STATE
// fidelity and has never failed — yet three save bugs still shipped, all the
// same shape: component-level PRESENTATION state that was missing from the
// snapshot or from the restore path. The engine oracle cannot see any of it:
//   1. a mid-conversation save restored with the # max_exchanges gate skipped
//      (buttons appeared early)                                     — 037183a
//   2. a restore showed a blank text box with no scene stack        — 03b14b3
//   3. a save on a turn with buttons AND input on screen came back
//      input-only                                                   — e070c2f
//
// This suite is the missing net. For each stable-point SHAPE it plays the real
// StoryPlayer to that point, captures the snapshot the app itself writes,
// unmounts, remounts through the `resumeSlot` path, and asserts that what the
// player SEES is identical — then that play continues correctly from there.
//
// Two mechanics carry the weight:
//   * The capture signal IS the app's own quiescence gate. `save_snapshot`
//     arriving means StoryPlayer decided "this is a save point" (flow IDLE,
//     nothing generating or streaming), so the projection taken right after it
//     is the settled screen, never a half-revealed one.
//   * Equivalence is asserted on a flat PROJECTION of the screen (lines,
//     nameplates, buttons, input, continue prompt) rather than a DOM subtree
//     diff: a restored line living in a `.prior-group` instead of the live
//     `.dialogue` slot renders identically to the player and must not fail.
//     Every case also carries non-vacuity assertions so a blank-vs-blank
//     comparison can never pass.
//
// No disk, no Rust: `save_snapshot` / `load_snapshot` are served from an
// in-memory slot map in the invoke mock.

import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { timerDisplay } from "$lib/stores/timerDisplayStore";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import { fnv1a } from "$lib/speculation";
import { readStory } from "$lib/conformance/walk";
import type { StoryMedia } from "$lib/bridge";
import type { StoryIncludeFile } from "$lib/inkInclude";
import type { SaveSnapshot } from "$lib/save/saveTypes";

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

// --- Fixtures -------------------------------------------------------------
// Inline, like every other mounted suite: these are engine shapes, not story
// content, and they stay out of the story corpus (and its audit gate).

const CHARACTERS_BLOCK = `
/*
CHARACTERS:
  coach:
    description: A warm, direct trainer.
    default: coach
*/
`;

/** Shape 1 — plain choice settle: authored prose, buttons, no conversation. */
const CHOICE_SETTLE_INK = `${CHARACTERS_BLOCK}
-> hall

=== hall ===
# max_exchanges: 0
The hall is quiet.

+ [Go left] -> left_room
+ [Go right] -> right_room

=== left_room ===
You step into the left room.
-> END

=== right_room ===
You step into the right room.
-> END
`;

/** Shape 1b (Agentic Ink 1.17) — a HUD button with a long cooldown, pressed
 *  in the first room, saved at the second room's settle. */
const HUD_COOLDOWN_INK = `${CHARACTERS_BLOCK}
-> hall

=== hall ===
# hud_action: flip, Flip a coin, flip_action
# hud_cooldown: flip, 600
# max_exchanges: 0
The hall is quiet.

+ [Go on] -> corridor

=== corridor ===
# max_exchanges: 0
The corridor is long.

+ [Finish] -> done

=== done ===
The end of the corridor.
-> END

=== flip_action ===
Heads.
-> DONE
`;

/** Shape 2 — armed conversation turn mid-gate: the buttons stay hidden until
 *  the exchange gate opens, so the restored exchange count is observable. */
const GATE_INK = `${CHARACTERS_BLOCK}
-> talk

=== talk ===
# speaker: coach
# max_exchanges: 3
# show_choices: after_max
# beat: Greet the player and ask what they want to work on.

+ [That's enough] -> wrap

=== wrap ===
The session ends.
-> END
`;

/** Shape 3 — the scene's buttons AND the armed input on screen together
 *  (bug 3's shape: a conversation beat with exchanges left in a knot that
 *  also offers choices). */
const BUTTONS_AND_INPUT_INK = `${CHARACTERS_BLOCK}
-> lounge

=== lounge ===
# speaker: coach
# max_exchanges: 6
# show_choices: always
# beat: Ask the player what they want to do next.

+ [You call it, coach] -> picked
+ [That's enough for today] -> done

=== picked ===
The coach picks the next exercise.
-> END

=== done ===
The session ends.
-> END
`;

/** Shape 4a — a mid-scene stack of several same-knot utterances, mixing
 *  spoken lines with narration: a generated line, an authored narration line
 *  queued behind it, then a second generated line in
 *  a sibling stitch (same knot ⇒ the stack keeps growing). The narration
 *  breaks the speaker run, which is what makes nameplate GROUPING — not just
 *  line order — observable across the round trip. */
const PROSE_STACK_INK = `${CHARACTERS_BLOCK}
-> briefing

=== briefing ===
# speaker: coach
# max_exchanges: 0
# beat: Lay out the house rules in one short line.
Someone coughs at the back of the room.

+ [Ask about the rake] -> follow_up

= follow_up
# beat: Answer the question about the rake in one line.
+ [Deal me in] -> table

=== table ===
The cards come out.
-> END
`;

/** Shape 4b — the stack cap (MAX_PRIOR_UTTERANCES = 20 in StoryPlayer):
 *  twenty-two generated lines in ONE knot, so the settled screen is 20 kept
 *  lines plus the live one and the oldest has aged out. */
const STACK_CAP = 20;
const STACK_CAP_LINES = STACK_CAP + 2;
const STACK_CAP_INK = `${CHARACTERS_BLOCK}
-> ledger

=== ledger ===
# speaker: coach
# max_exchanges: 0
# beat: Say line 1.

+ [Next] -> l2
${Array.from({ length: STACK_CAP_LINES - 1 }, (_, i) => {
  const n = i + 2;
  const next = n < STACK_CAP_LINES ? `+ [Next] -> l${n + 1}` : "+ [Done] -> after";
  return `
= l${n}
# beat: Say line ${n}.
${next}
`;
}).join("")}
=== after ===
The ledger closes.
-> END
`;

/** A two-character story. A save belongs to the STORY: one set of slots
 *  however many characters are in play, with the cast recorded inside. */
const TWO_CHARACTER_INK = `
/*
CHARACTERS:
  coach:
    description: A warm, direct trainer.
    default: coach
  medic:
    description: A steady field medic.
    default: medic
*/
-> triage

=== triage ===
# speaker: coach
# max_exchanges: 0
# beat: Say line 1.

+ [Ask the medic] -> medic_turn

=== medic_turn ===
# speaker: medic
# max_exchanges: 0
# beat: Say line 2.

+ [Done] -> outside

=== outside ===
Shift over.
-> END
`;

/** Shape 5 — timers: one story-scoped clock (keeps remaining time across a
 *  restore) and one knot-scoped clock (restarts from full). Both are long and
 *  destination-less so neither fires or holds the scene during the test. */
const TIMER_INK = `${CHARACTERS_BLOCK}
-> vigil

=== vigil ===
# max_exchanges: 0
# timer_scope: story
# timer_duration: 60
# timer: story_clock
The clock in the hall keeps its own time.

+ [Settle in] -> watching

= watching
# timer_scope: knot
# timer_duration: 45
# timer: scene_clock
+ [Keep waiting] -> outside

=== outside ===
You step outside.
-> END
`;

/** Shape 6 — content the player is still owed at the capture point: authored
 *  prose queued behind a beat, and (from the earlier prose line) a parked
 *  beat. Both live only in component locals at that settle. */
const OWED_CONTENT_INK = `${CHARACTERS_BLOCK}
-> studio

=== studio ===
# max_exchanges: 0
The kiln door hangs open.
# speaker: coach
# beat: Ask what brings them in.
Heat rolls out in a slow wave.

+ [Step inside] -> inside

=== inside ===
You step inside.
-> END
`;

/** Shape 7 — STORY_STAT mirrors after a restore: the permanent record on disk
 *  wins over the snapshot's mirror values (STORY_STATs are rollback-immune,
 *  matching how .has()/.unlock() already read live). Covers
 *  both kinds: a numeric counter and a 1.4 text stat. */
const STORY_STAT_INK = `${CHARACTERS_BLOCK}
STORY_STAT shifts = 0
STORY_STAT cover_name = ""

-> hall

=== hall ===
# max_exchanges: 0
The hall is quiet.

+ [Check the ledger] -> ledger

=== ledger ===
{ STORY_STAT.cover_name == "": The name is gone. - else: The name is {STORY_STAT.cover_name}. }
Shift {STORY_STAT.shifts} on the books.
-> END
`;

/** Shape 8 — resume at the `...` pause in front of a monologue (the showcase's
 *  timed monologue room, field report). The save point is the pause; the tap
 *  after the resume opens the speech. */
const MONOLOGUE_RESUME_INK = `${CHARACTERS_BLOCK}
-> pep_room

=== pep_room ===
The coach steps up to the whiteboard.
...
# speaker: coach
# type: monologue
# max_statements: 2
# beat: Deliver a short pep talk about pacing.
...
+ [Head out] -> wrap

=== wrap ===
You head out.
-> END
`;

/** Shape 9 — the media persistence MODE: a picture shown in the first knot,
 *  saved there, then three knot changes. With the mode on, the picture stays
 *  up through `corridor` and `put_away` (which turns the mode off after the
 *  entry clear has run) and goes at `outside`. With the mode off it goes at
 *  the first knot change. The checkpoint makes the opening settle write that
 *  slot too. */
const persistentMediaInk = (mode: "on" | "off") => `${CHARACTERS_BLOCK}
-> gallery

=== gallery ===
# checkpoint: The Lantern
# max_exchanges: 0
# media: lantern.png
${mode === "on" ? "# media_persistent: true" : ""}
A lantern hangs on the wall.

+ [Walk on] -> corridor

=== corridor ===
# max_exchanges: 0
The corridor is long.

+ [Turn the lamp down] -> put_away

=== put_away ===
# media_persistent: false
# max_exchanges: 0
The flame sinks to nothing.

+ [Leave] -> outside

=== outside ===
# max_exchanges: 0
The street is empty.

+ [Go home] -> home

=== home ===
Home again.
-> END
`;

const LANTERN: StoryMedia = {
  filename: "lantern.png",
  path: "/save_round_trip/media/lantern.png",
  description_path: null,
  media_type: "Image",
};

// --- Mock plumbing --------------------------------------------------------

let currentInk = CHOICE_SETTLE_INK;
/** The story folder's media as get_story reports it. */
let currentMedia: StoryMedia[] = [];
let currentIncludes: StoryIncludeFile[] = [];
/** The story's `VAR _version` as get_story reports it (save provenance). */
let storyVersion: string | null = null;
/** Stand-in for the backend's blake3 content hash: any edit to the served
 *  source changes it, which is all save provenance needs. */
function storyHash(): string {
  return `test:${fnv1a(currentInk)}`;
}
let replyCounter = 0;
/** Served by the story_stat_load_all mock — "what stats.yaml says right now".
 *  Mutable so a test can simulate the record moving between save and load. */
let statsOnDisk: Record<string, unknown> = {};
/** Every snapshot JSON the component wrote, newest last, with its slot. */
let savedSlots: Array<{ slot: string; json: string }> = [];
/** Raw args of every save_snapshot invoke — pins what keys the save path
 *  is allowed to depend on. */
let saveInvokeArgs: Array<Record<string, unknown>> = [];
/** Prompts handed to stream_completion — the reply-generation oracle. */
let llmPrompts: string[] = [];
/** Off by default (no memory session → no first-seen recall). On, the coach
 *  has one remembered line, and a CANCELLABLE compaction (one carrying a
 *  request id — the background lane) never finishes on its own: it only
 *  ends when cancel_generation aborts it. That holds a reunion recall in
 *  flight exactly when the test wants to tap. */
let memoryEnabled = false;
/** Every compact_memories call: its request id (undefined = uncancellable). */
let compactionCalls: Array<{ requestId: string | undefined; characterName: string }> = [];
const heldCompactions = new Map<string, (e: unknown) => void>();
/** Which characters' cancellable compactions are held (null = every one).
 *  Everyone else's resolves at once — the showcase case lets the guide's
 *  reunion finish and holds only Vale's, as in the field log. */
let holdCompactionFor: string | null = null;

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();

function emitEvent(name: string, payload: unknown): void {
  for (const cb of eventListeners.get(name) ?? []) cb({ payload });
}

/** Deterministic canned dialogue, keyed off the beat text in the prompt. */
function replyFor(prompt: string): string {
  if (prompt.includes("quick, punchy aside")) {
    // The showcase's timed monologue room: three directed marks + one verbatim.
    return JSON.stringify({
      dialogue:
        "1. Those scuffs say someone left in a hurry.\n2. A careless eye would walk right past them.\n" +
        "3. You keep coming back, and that tells me plenty.\n4. I keep a file on regulars. Yours is getting thick.",
    });
  }
  if (prompt.includes("pep talk about pacing")) {
    return JSON.stringify({ dialogue: "1. Start slow, finish fast.\n2. The last lap is yours." });
  }
  const numbered = prompt.match(/Say line (\d+)\./);
  if (numbered) return JSON.stringify({ dialogue: `Line ${numbered[1]}.` });
  if (prompt.includes("Ask what brings them in")) {
    return JSON.stringify({ dialogue: "What brings you in?" });
  }
  if (prompt.includes("what they want to do next")) {
    return JSON.stringify({ dialogue: `Lounge line ${++replyCounter}.` });
  }
  return JSON.stringify({ dialogue: `Coach line ${++replyCounter}.` });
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
    switch (cmd) {
      case "get_story":
        return {
          id: "save_round_trip",
          path: "/save_round_trip",
          ink_path: "/save_round_trip/save_round_trip.ink",
          ink_content: currentInk,
          // A multi-file story: the files its main file INCLUDEs, as the
          // loader would hand them over. Empty for the single-file stories.
          includes: currentIncludes,
          content_hash: storyHash(),
          media: currentMedia,
          metadata: {
            title: "Save Round Trip",
            description: null,
            author: null,
            version: storyVersion,
            agentic_ink_schema: null,
            schema_compatibility: {
              status: "supported",
              effective: "1.0",
              maximum_supported: "1.7",
            },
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
      case "get_character": {
        const id = String(args?.id ?? "coach");
        const names: Record<string, string> = {
          coach: "Coach Reyes",
          medic: "Medic Ortiz",
          // The showcase case's cast.
          aria_vale_base: "Detective Vale",
          sarah_baker_base: "Sarah Baker",
          reyes_mendez_coach: "Coach Mendez",
        };
        return {
          id,
          path: `/characters/${id}`,
          definition_path: `/characters/${id}/${id}.toml`,
          definition: {
            name: names[id] ?? id,
            personality: "Warm, direct, and encouraging.",
          },
          images: [],
        };
      }
      case "get_current_settings":
        // Real-ish settings so initAgenticStoryAPI runs and timerManager
        // exists. Speculation off: a pre-generated beat would answer prompts
        // this suite wants to observe.
        return { llm: { predictive_generation: false }, ui: undefined };
      case "ensure_dialogue_slots":
        return {
          dialogue_slot_base: 3,
          dialogue_slot_count: 1,
          n_parallel: 4,
          relaunched: false,
          max_character_slots: 4,
        };
      case "get_llm_status":
        // Same model on both sides of the round trip — no mismatch toast.
        return { loaded: true, model_name: "test-model.gguf", port: 8080 };
      case "stream_completion": {
        const requestId = args?.requestId as string;
        const prompt = String(args?.prompt ?? "");
        llmPrompts.push(prompt);
        const reply = replyFor(prompt);
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: reply, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: reply,
            tokenCount: 8,
            durationMs: 40,
            timeToFirstTokenMs: 10,
          });
        }, 40);
        return null;
      }
      case "simple_completion":
        return "ok";
      case "open_memory_session":
        return memoryEnabled ? "memory-session-1" : null;
      case "get_memory_timeline":
        return memoryEnabled
          ? [
              {
                frame_id: 1,
                search_text: "Coach Reyes: Good to see you back on the track.",
                timestamp: Math.floor(Date.now() / 1000) - 3600,
                kind: "utterance",
              },
            ]
          : [];
      case "compact_memories": {
        const requestId = args?.requestId as string | undefined;
        const characterName = String(args?.characterName ?? "");
        compactionCalls.push({ requestId, characterName });
        if (requestId && (holdCompactionFor === null || holdCompactionFor === characterName)) {
          return new Promise((_resolve, reject) => heldCompactions.set(requestId, reject));
        }
        const said =
          characterName === "Coach Reyes"
            ? "You coached the player on the track before."
            : `${characterName} has met the player in this gallery before.`;
        return { said: [said], heard: [], unattributed: [] };
      }
      case "cancel_generation": {
        const reject = heldCompactions.get(String(args?.requestId));
        if (reject) {
          heldCompactions.delete(String(args?.requestId));
          reject(new Error("generation-cancelled"));
        }
        return null;
      }
      case "save_snapshot": {
        const slot = String(args?.slot);
        const json = String(args?.snapshotJson);
        savedSlots.push({ slot, json });
        saveInvokeArgs.push({ ...(args ?? {}) });
        return {
          slot,
          character_ids: ["coach"],
          created_at: new Date().toISOString(),
          playtime_seconds: 0,
          current_knot: null,
          model_name: "test-model.gguf",
          size_bytes: json.length,
        };
      }
      case "load_snapshot": {
        const slot = String(args?.slot);
        const hit = [...savedSlots].reverse().find((s) => s.slot === slot);
        if (!hit) throw new Error(`No snapshot in slot ${slot}`);
        return hit.json;
      }
      case "list_saves":
        return [];
      case "story_stat_load_all":
        return {
          times_played: 1,
          times_died: 0,
          times_completed: 0,
          first_played: null,
          last_played: null,
          ...statsOnDisk,
        };
      default:
        return null;
    }
  }),
  convertFileSrc: (path: string) => `asset://${path}`,
}));

// The dictation sinks the component installs, live ones only — lets a test
// deliver a transcript exactly the way dictation.ts's deliver() does, with no
// speech sidecar in the loop.
const dictationSinks = vi.hoisted(() => [] as import("$lib/dictation").DictationSink[]);
vi.mock("$lib/dictation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("$lib/dictation")>();
  return {
    ...actual,
    pushDictationSink: (sink: import("$lib/dictation").DictationSink) => {
      dictationSinks.push(sink);
      const dispose = actual.pushDictationSink(sink);
      return () => {
        const i = dictationSinks.lastIndexOf(sink);
        if (i !== -1) dictationSinks.splice(i, 1);
        dispose();
      };
    },
  };
});

import StoryPlayer from "./StoryPlayer.svelte";

// --- Harness --------------------------------------------------------------

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the player can actually see, flattened to DOM order. Comparing this
 *  (not DOM structure) is the oracle: a line restored into the kept-stack slot
 *  instead of the live slot looks the same and must not fail. */
interface Screen {
  /** Every dialogue/prose line on screen, kept lines first. */
  lines: string[];
  /** Nameplates in order — one per speaker run, so this pins grouping. */
  speakers: string[];
  choices: string[];
  hasInput: boolean;
  continuePrompt: boolean;
}

function norm(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

function project(container: HTMLElement): Screen {
  const lines: string[] = [];
  const speakers: string[] = [];
  const scroll = container.querySelector(".text-box-scroll");
  if (scroll) {
    for (const el of scroll.querySelectorAll(".speaker-name, .dialogue")) {
      if (el.classList.contains("measure-probe")) continue;
      const text = norm(el.textContent);
      if (!text) continue;
      if (el.classList.contains("speaker-name")) speakers.push(text);
      else lines.push(text);
    }
  }
  return {
    lines,
    speakers,
    choices: [...container.querySelectorAll("button.choice-button")].map((b) => norm(b.textContent)),
    hasInput: !!container.querySelector("input.text-input"),
    continuePrompt: !!container.querySelector(".continue-prompt"),
  };
}

/** Assert the restored screen matches the live one, field by field (each
 *  field fails as its own readable diff). */
function expectSameScreen(restored: Screen, live: Screen): void {
  expect(restored.lines).toEqual(live.lines);
  expect(restored.speakers).toEqual(live.speakers);
  expect(restored.choices).toEqual(live.choices);
  expect(restored.hasInput).toBe(live.hasInput);
  expect(restored.continuePrompt).toBe(live.continuePrompt);
}

function mountPlayer(
  resume?: { slot: string },
  cast: { characterId?: string; characterIds?: string[] } = { characterId: "coach" },
) {
  return render(StoryPlayer, {
    storyId: "save_round_trip",
    ...cast,
    // A save belongs to the story: the slot is all a resume needs, and the
    // cast comes back from inside the snapshot.
    ...(resume ? { resumeSlot: resume.slot } : {}),
    onExit: vi.fn(),
  });
}

/** Wait for the mount to finish and the scene to stop moving. */
async function waitForRest(container: HTMLElement): Promise<void> {
  await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 10000 });
  expect(container.querySelector(".error-screen")).toBeNull();
  await waitFor(() => expect(container.querySelector(".text-box-thinking")).toBeNull(), {
    timeout: 10000,
  });
  // A restore that still advances (legacy path) needs a beat to get there.
  await sleep(400);
  await waitFor(() => expect(container.querySelector(".text-box-thinking")).toBeNull(), {
    timeout: 10000,
  });
}

/** Wait until the component writes another snapshot. That write IS the app's
 *  quiescence verdict, so it doubles as the settle signal. */
async function waitForSave(from: number, what: string): Promise<string> {
  await waitFor(
    () => {
      if (savedSlots.length <= from) {
        throw new Error(`No snapshot was captured at: ${what}`);
      }
    },
    { timeout: 10000 },
  );
  await sleep(120); // let the settled frame render
  return savedSlots[savedSlots.length - 1].json;
}

function parseSnapshot(json: string): SaveSnapshot {
  return JSON.parse(json) as SaveSnapshot;
}

function tap(container: HTMLElement): void {
  const player = container.querySelector<HTMLElement>("[data-story-player]");
  expect(player).not.toBeNull();
  player!.click();
}

/** Tap until `text` is on screen. A tap that lands mid-reveal is consumed as
 *  "skip the typewriter", so a single timed tap is not enough. */
async function tapUntilText(container: HTMLElement, text: string): Promise<void> {
  const deadline = Date.now() + 10000;
  while (!(container.textContent ?? "").includes(text)) {
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out tapping toward "${text}". On screen: ${JSON.stringify(project(container))}`,
      );
    }
    tap(container);
    await sleep(250);
  }
  await sleep(200);
}

/** Tap until the screen changes, then return the settled screen. Used where
 *  the next piece is generated (its text is not knowable up front). */
async function tapUntilChange(container: HTMLElement, what: string): Promise<Screen> {
  const before = JSON.stringify(project(container));
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    tap(container);
    await sleep(300);
    if (container.querySelector(".text-box-thinking")) continue;
    if (JSON.stringify(project(container)) === before) continue;
    await sleep(300);
    const settled = project(container);
    if (JSON.stringify(settled) !== before) return settled;
  }
  throw new Error(`Screen never changed while tapping toward: ${what}`);
}

function clickChoice(container: HTMLElement, label: string): void {
  const button = [...container.querySelectorAll<HTMLButtonElement>("button.choice-button")].find(
    (b) => norm(b.textContent) === label,
  );
  if (!button) {
    throw new Error(
      `Choice "${label}" not on screen. Buttons: ${JSON.stringify(project(container).choices)}`,
    );
  }
  button.click();
}

async function typeAndSend(container: HTMLElement, text: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>("input.text-input");
  expect(input, "conversation input must be mounted to send a reply").not.toBeNull();
  await fireEvent.input(input!, { target: { value: text } });
  const send = container.querySelector<HTMLButtonElement>("button.send-button")!;
  await waitFor(() => expect(send.dataset.turnReady).toBe("true"), { timeout: 10000 });
  await fireEvent.click(send);
}

/** Manual save through the real UI: hamburger → Save/Load → first slot. Used
 *  where the app doesn't autosave (and to cover the manual path itself). */
async function manualSave(container: HTMLElement): Promise<string> {
  const from = savedSlots.length;
  container.querySelector<HTMLButtonElement>("button.hamburger-button")!.click();
  await waitFor(() => {
    const entry = [...container.querySelectorAll<HTMLButtonElement>("button[role='menuitem']")].find(
      (b) => (b.textContent ?? "").includes("Save"),
    );
    expect(entry).toBeTruthy();
    entry!.click();
  });
  await waitFor(() => {
    const saveButton = container.querySelector<HTMLButtonElement>(
      ".saveload-dialog .slot-row:not(.autosave, .checkpoint) .btn-primary",
    );
    expect(saveButton).toBeTruthy();
    expect(saveButton!.disabled).toBe(false);
    saveButton!.click();
  });
  const json = await waitForSave(from, "manual save");
  // Saving deliberately leaves the dialog open (the slot row fills in) —
  // close it so the projection sees the story, not the overlay.
  container.querySelector<HTMLButtonElement>(".saveload-dialog [data-pad-back]")!.click();
  await waitFor(() => expect(container.querySelector(".saveload-dialog")).toBeNull(), {
    timeout: 5000,
  });
  return json;
}

/** Live timers keyed by name. Duplicate names are an error here (a restore
 *  that BOTH re-created a timer and re-armed it from the story would silently
 *  hide behind a last-one-wins map). */
function timersByName(): Record<string, { elapsedMs: number; durationMs: number; scope: string }> {
  const timers = get(timerDisplay).timers;
  const names = timers.map((t) => t.name);
  expect(new Set(names).size, `duplicate live timers: ${JSON.stringify(names)}`).toBe(names.length);
  const out: Record<string, { elapsedMs: number; durationMs: number; scope: string }> = {};
  for (const t of timers) {
    out[t.name] = { elapsedMs: t.elapsedMs, durationMs: t.durationMs, scope: t.scope };
  }
  return out;
}

beforeEach(() => {
  currentInk = CHOICE_SETTLE_INK;
  currentMedia = [];
  currentIncludes = [];
  storyVersion = null;
  replyCounter = 0;
  savedSlots = [];
  saveInvokeArgs = [];
  llmPrompts = [];
  statsOnDisk = {};
  memoryEnabled = false;
  compactionCalls = [];
  heldCompactions.clear();
  holdCompactionFor = null;
  eventListeners.clear();
});

// --- The round trips ------------------------------------------------------

describe("save/restore round trip (mounted)", () => {
  it(
    "restores a plain choice settle: the scene's text and its exact affordances",
    { timeout: 30000 },
    async () => {
      currentInk = CHOICE_SETTLE_INK;
      const first = mountPlayer();
      let live: Screen;
      try {
        await waitForRest(first.container);
        await waitForSave(0, "the opening choice settle");
        live = project(first.container);

        // Non-vacuity: this is a prose scene with two buttons and NO input —
        // `# max_exchanges: 0` means the player's turn is not open here.
        expect(live.lines).toEqual(["The hall is quiet."]);
        expect(live.choices).toEqual(["Go left", "Go right"]);
        expect(live.hasInput).toBe(false);
      } finally {
        first.unmount();
      }

      const second = mountPlayer({ slot: "autosave" });
      try {
        await waitForRest(second.container);
        expectSameScreen(project(second.container), live);

        // ...and play continues into the branch the buttons promise.
        clickChoice(second.container, "Go left");
        await waitFor(
          () => expect(second.container.textContent).toContain("You step into the left room"),
          { timeout: 10000 },
        );
      } finally {
        second.unmount();
      }
    },
  );

  it(
    "restores HUD buttons with a running cooldown (the lock survives the save)",
    { timeout: 40000 },
    async () => {
      currentInk = HUD_COOLDOWN_INK;
      const first = mountPlayer();
      let snapshot: SaveSnapshot;
      try {
        await waitForRest(first.container);
        await waitForSave(0, "the opening choice settle");

        const flip = first.container.querySelector<HTMLButtonElement>('button[data-hud-id="flip"]');
        expect(flip, "the declared HUD button is on screen").not.toBeNull();
        expect(flip!.classList.contains("cooling")).toBe(false);
        flip!.click();
        await waitFor(
          () =>
            expect(
              first.container.querySelector('button[data-hud-id="flip"]')?.classList.contains("cooling"),
            ).toBe(true),
          { timeout: 10000 },
        );

        // A second press while locked does nothing but explain itself.
        first.container.querySelector<HTMLButtonElement>('button[data-hud-id="flip"]')!.click();
        await waitFor(
          () =>
            expect(first.container.querySelector(".hud-btn-feedback")?.textContent).toMatch(
              /^available in \d+\.\d seconds$/,
            ),
          { timeout: 5000 },
        );

        const from = savedSlots.length;
        clickChoice(first.container, "Go on");
        snapshot = parseSnapshot(await waitForSave(from, "the corridor settle"));
      } finally {
        first.unmount();
      }

      // The save carries the button, its declared cooldown, and the time left.
      expect(snapshot.hud).toHaveLength(1);
      expect(snapshot.hud![0]).toMatchObject({ id: "flip", cooldown_sec: 600, enabled: true });
      expect(snapshot.hud![0].cooldown_remaining_ms).toBeGreaterThan(590_000);
      expect(snapshot.hud![0].cooldown_remaining_ms).toBeLessThanOrEqual(600_000);

      const second = mountPlayer({ slot: "autosave" });
      try {
        await waitForRest(second.container);
        const flip = second.container.querySelector<HTMLButtonElement>('button[data-hud-id="flip"]');
        expect(flip, "the HUD button comes back after a load").not.toBeNull();
        expect(flip!.classList.contains("cooling")).toBe(true);

        // Still locked: a press is refused with the remaining time.
        flip!.click();
        await waitFor(
          () =>
            expect(second.container.querySelector(".hud-btn-feedback")?.textContent).toMatch(
              /^available in \d+\.\d seconds$/,
            ),
          { timeout: 5000 },
        );
      } finally {
        second.unmount();
      }
    },
  );

  it(
    "restores an armed conversation turn mid-gate, exchange count intact",
    { timeout: 40000 },
    async () => {
      currentInk = GATE_INK;
      const first = mountPlayer();
      let live: Screen;
      let snapshot: SaveSnapshot;
      try {
        await waitForRest(first.container);
        await waitForSave(0, "the opening conversation beat");

        // Two exchanges into a three-exchange gate: the buttons are still
        // held back (`# show_choices: after_max`).
        let from = savedSlots.length;
        await typeAndSend(first.container, "Legs today.");
        await waitForSave(from, "the first reply settling");
        from = savedSlots.length;
        await typeAndSend(first.container, "And some rowing.");
        const json = await waitForSave(from, "the second reply settling");

        snapshot = parseSnapshot(json);
        live = project(first.container);
        expect(live.hasInput).toBe(true);
        expect(live.choices).toEqual([]);
        // The gate state must be IN the snapshot — this is the mid-conversation
        // save the `conversation` block exists for.
        expect(snapshot.conversation?.exchange_count).toBe(2);
      } finally {
        first.unmount();
      }

      const second = mountPlayer({ slot: "autosave" });
      try {
        await waitForRest(second.container);
        expectSameScreen(project(second.container), live);

        // The next generated reply must still carry the scene's direction:
        // a restored conversation is otherwise a different conversation.
        const promptsBefore = llmPrompts.length;
        await typeAndSend(second.container, "Ready when you are.");
        await waitFor(() => expect(llmPrompts.length).toBeGreaterThan(promptsBefore), {
          timeout: 10000,
        });
        expect(llmPrompts[llmPrompts.length - 1]).toContain(
          "Greet the player and ask what they want to work on",
        );

        // Exchange 3 of 3 closes the gate: the buttons appear after exactly
        // ONE more reply. A restore that reset the count to zero would need
        // three.
        await waitFor(
          () => expect(project(second.container).choices).toEqual(["That's enough"]),
          { timeout: 10000 },
        );
      } finally {
        second.unmount();
      }
    },
  );

  it(
    "restores a turn that had buttons AND the input on screen together",
    { timeout: 30000 },
    async () => {
      currentInk = BUTTONS_AND_INPUT_INK;
      const first = mountPlayer();
      let live: Screen;
      try {
        await waitForRest(first.container);
        await waitForSave(0, "the conversation beat settling");
        live = project(first.container);

        // Non-vacuity: this is the cancel-and-select stable point — the
        // scene's buttons ride alongside the armed input (bug 3's shape).
        expect(live.choices).toEqual(["You call it, coach", "That's enough for today"]);
        expect(live.hasInput).toBe(true);
        expect(live.lines).toEqual(["Lounge line 1."]);
        expect(live.speakers).toEqual(["Coach Reyes"]);
      } finally {
        first.unmount();
      }

      const second = mountPlayer({ slot: "autosave" });
      try {
        await waitForRest(second.container);
        expectSameScreen(project(second.container), live);

        // Both affordances still work after the restore: the typed reply
        // lands, the turn comes back with the scene's buttons still on
        // screen, and the button then takes its branch.
        await typeAndSend(second.container, "Something light.");
        await waitFor(
          () =>
            expect(
              second.container.querySelector<HTMLButtonElement>("button.send-button")!.dataset
                .turnReady,
            ).toBe("true"),
          { timeout: 10000 },
        );
        const afterReply = project(second.container);
        expect(afterReply.lines.length).toBeGreaterThan(live.lines.length);
        expect(afterReply.choices).toEqual(live.choices);
        clickChoice(second.container, "That's enough for today");
        await waitFor(() => expect(second.container.textContent).toContain("The session ends"), {
          timeout: 10000,
        });
      } finally {
        second.unmount();
      }
    },
  );

  it(
    "shows the player's typed and dictated lines inline under You, and restores them",
    { timeout: 40000 },
    async () => {
      currentInk = GATE_INK;
      const first = mountPlayer();
      let live: Screen;
      try {
        await waitForRest(first.container);
        await waitForSave(0, "the opening conversation beat");

        // Typed.
        let from = savedSlots.length;
        await typeAndSend(first.container, "Legs today.");
        await waitForSave(from, "the typed reply settling");

        // Dictated: the box fills (as it would live, word by word), then the
        // transcript is sent — and the box must be empty afterwards.
        const send = first.container.querySelector<HTMLButtonElement>("button.send-button")!;
        await waitFor(() => expect(send.dataset.turnReady).toBe("true"), { timeout: 10000 });
        const sink = dictationSinks[dictationSinks.length - 1];
        expect(sink, "StoryPlayer must install a dictation sink").toBeTruthy();
        from = savedSlots.length;
        sink.setText("And some rowing.");
        expect(sink.canSubmit()).toBe(true);
        sink.submit("And some rowing.");
        const json = await waitForSave(from, "the dictated reply settling");

        const input = first.container.querySelector<HTMLInputElement>("input.text-input")!;
        expect(input.value).toBe("");

        live = project(first.container);
        // Character line, what the player said, the reply — twice over. The
        // player's lines carry their own "You" label in the run order.
        const typedAt = live.lines.indexOf("Legs today.");
        const dictatedAt = live.lines.indexOf("And some rowing.");
        expect(typedAt).toBeGreaterThan(0);
        expect(dictatedAt).toBeGreaterThan(typedAt + 1);
        expect(live.lines.length).toBeGreaterThan(dictatedAt + 1);
        expect(live.speakers.filter((s) => s === "You")).toHaveLength(2);
        expect(live.speakers[0]).toBe("Coach Reyes");
        // A reply after a player line always restarts its nameplate.
        expect(live.speakers.at(-1)).toBe("Coach Reyes");

        // The flag is in the save itself, not reconstructed on load.
        const stack = parseSnapshot(json).presentation?.scene_stack ?? [];
        expect(stack.filter((u) => u.player).map((u) => u.text)).toEqual([
          "Legs today.",
          "And some rowing.",
        ]);
      } finally {
        first.unmount();
      }

      const second = mountPlayer({ slot: "autosave" });
      try {
        await waitForRest(second.container);
        expectSameScreen(project(second.container), live);
      } finally {
        second.unmount();
      }
    },
  );

  it(
    "still loads a snapshot written before the presentation block existed",
    { timeout: 40000 },
    async () => {
      currentInk = GATE_INK;
      const first = mountPlayer();
      let live: Screen;
      try {
        await waitForRest(first.container);
        await waitForSave(0, "the opening conversation beat");
        let from = savedSlots.length;
        await typeAndSend(first.container, "Legs today.");
        await waitForSave(from, "the first reply settling");
        from = savedSlots.length;
        await typeAndSend(first.container, "And some rowing.");
        const json = await waitForSave(from, "the second reply settling");
        live = project(first.container);
        // Non-vacuity: the player's own lines are on screen, so the fallback
        // must rebuild them (from the transcript's user entries) to match.
        expect(live.lines).toContain("Legs today.");
        expect(live.lines).toContain("And some rowing.");

        // An old save on disk: same snapshot, no presentation block. Restore
        // must fall back to rebuilding what the transcript can carry rather
        // than failing or blanking the box.
        const legacy = parseSnapshot(json) as SaveSnapshot & { presentation?: unknown };
        delete legacy.presentation;
        savedSlots.push({ slot: "slot_05", json: JSON.stringify(legacy) });
      } finally {
        first.unmount();
      }

      const second = mountPlayer({ slot: "slot_05" });
      try {
        await waitForRest(second.container);
        // A conversation is the case the transcript CAN reconstruct, so the
        // old path still lands on the same screen here.
        expectSameScreen(project(second.container), live);
        expect(project(second.container).hasInput).toBe(true);

        // And the gate still counts from where the save left it (the
        // `conversation` block predates this change and still carries it).
        await typeAndSend(second.container, "Ready when you are.");
        await waitFor(
          () => expect(project(second.container).choices).toEqual(["That's enough"]),
          { timeout: 10000 },
        );
      } finally {
        second.unmount();
      }
    },
  );

  it(
    "restores a mid-scene stack of several utterances, nameplate grouping intact",
    { timeout: 30000 },
    async () => {
      currentInk = PROSE_STACK_INK;
      const first = mountPlayer();
      let live: Screen;
      try {
        await waitForRest(first.container);
        await waitForSave(0, "the briefing's opening line");

        // Tap the queued narration onto the stack, then take the sibling
        // stitch so a second spoken line lands beneath it.
        await tapUntilText(first.container, "Someone coughs at the back of the room.");
        const from = savedSlots.length;
        clickChoice(first.container, "Ask about the rake");
        await waitForSave(from, "the follow-up line stacking");

        live = project(first.container);
        // Non-vacuity: three same-knot lines and TWO nameplates — the
        // nameless narration in the middle breaks the coach's speaker run.
        expect(live.lines).toHaveLength(3);
        expect(live.lines[1]).toBe("Someone coughs at the back of the room.");
        expect(live.speakers).toEqual(["Coach Reyes", "Coach Reyes"]);
      } finally {
        first.unmount();
      }

      const second = mountPlayer({ slot: "autosave" });
      try {
        await waitForRest(second.container);
        expectSameScreen(project(second.container), live);

        // The knot change still clears the box — the restored stack is a
        // scene's worth of lines, not a permanent fixture.
        clickChoice(second.container, "Deal me in");
        await waitFor(
          () => expect(project(second.container).lines).toEqual(["The cards come out."]),
          { timeout: 10000 },
        );
      } finally {
        second.unmount();
      }
    },
  );

  it(
    "restores a full stack at the line cap, oldest lines aged out",
    { timeout: 90000 },
    async () => {
      currentInk = STACK_CAP_INK;
      const first = mountPlayer();
      let live: Screen;
      try {
        await waitForRest(first.container);
        await waitForSave(0, "the first generated line");
        for (let n = 2; n <= STACK_CAP_LINES; n++) {
          const from = savedSlots.length;
          clickChoice(first.container, "Next");
          await waitForSave(from, `line ${n} generating`);
        }

        live = project(first.container);
        // STACK_CAP kept lines plus the live one; the oldest have aged out.
        const firstVisible = STACK_CAP_LINES - STACK_CAP;
        expect(live.lines).toEqual(
          Array.from({ length: STACK_CAP + 1 }, (_, i) => `Line ${firstVisible + i}.`),
        );
      } finally {
        first.unmount();
      }

      const second = mountPlayer({ slot: "autosave" });
      try {
        await waitForRest(second.container);
        expectSameScreen(project(second.container), live);
      } finally {
        second.unmount();
      }
    },
  );

  it(
    "keeps ONE save per story when several characters are in play, cast recorded inside",
    { timeout: 40000 },
    async () => {
      currentInk = TWO_CHARACTER_INK;
      const first = mountPlayer(undefined, { characterIds: ["coach", "medic"] });
      let live: Screen;
      try {
        await waitForRest(first.container);
        const json = await waitForSave(0, "the two-character opening");

        // The save path may depend on the STORY and the slot — nothing else.
        // Keying it on a "primary" character is what made one run produce a
        // different save per cast, and the launcher list one row per folder.
        expect(Object.keys(saveInvokeArgs[0]).sort()).toEqual([
          "slot",
          "snapshotJson",
          "storyId",
        ]);

        // The cast rides INSIDE the snapshot — that's what lets a slot say
        // "…with these characters" (and lets a load re-bind them).
        const snapshot = parseSnapshot(json);
        expect(snapshot.character_selections).toEqual({ coach: "coach", medic: "medic" });

        live = project(first.container);
        expect(live.speakers).toEqual(["Coach Reyes"]);
      } finally {
        first.unmount();
      }

      // Resume with NO launcher selection at all: the save's own cast has to
      // carry it, or the nameplate would come back wrong (or nameless).
      const second = mountPlayer({ slot: "autosave" }, {});
      try {
        await waitForRest(second.container);
        expectSameScreen(project(second.container), live);
        expect(project(second.container).speakers).toEqual(["Coach Reyes"]);

        // The second character is still bound too — their beat speaks under
        // their own nameplate after the story moves on.
        clickChoice(second.container, "Ask the medic");
        await waitFor(
          () => expect(project(second.container).speakers).toEqual(["Medic Ortiz"]),
          { timeout: 10000 },
        );
      } finally {
        second.unmount();
      }
    },
  );

  it(
    "restores timers by scope: story-scoped keeps remaining, knot-scoped restarts",
    { timeout: 40000 },
    async () => {
      currentInk = TIMER_INK;
      const first = mountPlayer();
      let live: Screen;
      let saved: ReturnType<typeof timersByName>;
      let savedElapsed: Record<string, number> = {};
      let json: string;
      try {
        await waitForRest(first.container);
        await waitForSave(0, "the vigil opening");
        const from = savedSlots.length;
        clickChoice(first.container, "Settle in");
        await waitForSave(from, "the knot-scoped clock arming");

        // Let real time pass so "preserved" and "restarted" cannot be
        // confused, then save manually (the autosave already fired at the
        // settle, before this dwell). Thresholds below are deliberately loose:
        // the timer loop accumulates rAF deltas, and jsdom's frame clock falls
        // behind wall time under load. The precise assertion is the DIFFERENCE
        // between the two restored clocks, further down.
        await sleep(3500);
        json = await manualSave(first.container);
        live = project(first.container);
        saved = timersByName();

        expect(saved.story_clock).toBeDefined();
        expect(saved.scene_clock).toBeDefined();
        expect(saved.story_clock.scope).toBe("story");
        expect(saved.scene_clock.scope).toBe("knot");
        expect(saved.story_clock.elapsedMs).toBeGreaterThan(1500);
        expect(saved.scene_clock.elapsedMs).toBeGreaterThan(1500);

        // Baseline for the restore comparison is what the SNAPSHOT recorded
        // (the store keeps ticking after the capture).
        const snapshot = parseSnapshot(json);
        expect(snapshot.timers.map((t) => t.config.timerName).sort()).toEqual([
          "scene_clock",
          "story_clock",
        ]);
        savedElapsed = Object.fromEntries(
          snapshot.timers.map((t) => [t.config.timerName, t.elapsedMs]),
        );
        expect(savedElapsed.story_clock).toBeGreaterThan(1500);
      } finally {
        first.unmount();
      }

      const second = mountPlayer({ slot: "slot_01" });
      try {
        await waitForRest(second.container);
        expectSameScreen(project(second.container), live);

        const restored = timersByName();
        expect(Object.keys(restored).sort()).toEqual(["scene_clock", "story_clock"]);
        expect(restored.story_clock.durationMs).toBe(saved.story_clock.durationMs);
        expect(restored.scene_clock.durationMs).toBe(saved.scene_clock.durationMs);
        // Knot-scoped is scene-local by declaration: walking back into the
        // scene re-arms it from full, so it now reads as "just started".
        expect(restored.scene_clock.elapsedMs).toBeLessThan(1500);
        // Story-scoped follows the player: it keeps the time it had spent.
        // Both restored clocks were created in the same tick of the same
        // loop, so the run-up since the restore cancels in the difference —
        // that difference IS the preserved elapsed (and it stays honest under
        // load, where jsdom's frame clock drifts at loop start).
        const preserved = restored.story_clock.elapsedMs - restored.scene_clock.elapsedMs;
        expect(preserved).toBeGreaterThan(savedElapsed.story_clock - 750);
        expect(preserved).toBeLessThan(savedElapsed.story_clock + 750);
      } finally {
        second.unmount();
      }
    },
  );

  it(
    "restores content the player is still owed: parked beat and queued prose",
    { timeout: 40000 },
    async () => {
      currentInk = OWED_CONTENT_INK;
      const first = mountPlayer();
      let live: Screen;
      const liveContinuation: Screen[] = [];
      try {
        await waitForRest(first.container);
        await waitForSave(0, "the studio's authored prose");
        live = project(first.container);

        // Non-vacuity: the settled screen owes the player more — a tap-to-
        // continue prompt, with the beat and the trailing prose line still
        // queued in component state.
        expect(live.lines).toEqual(["The kiln door hangs open."]);
        expect(live.continuePrompt).toBe(true);

        // Record what the rest of the scene plays out as, live.
        liveContinuation.push(await tapUntilChange(first.container, "the parked beat"));
        liveContinuation.push(await tapUntilChange(first.container, "the queued prose line"));
        // The parked beat really did speak, and the queued line really did
        // play — otherwise this test would pass on a restore that drops both.
        const liveText = liveContinuation.map((s) => s.lines.join(" ")).join(" ");
        expect(liveText).toContain("What brings you in?");
        expect(liveText).toContain("Heat rolls out in a slow wave.");
      } finally {
        first.unmount();
      }

      const second = mountPlayer({ slot: "autosave" });
      try {
        await waitForRest(second.container);
        expectSameScreen(project(second.container), live);

        // Replay equivalence: tapping on must play the same screens it did
        // live — the parked beat still speaks, the queued line still lands.
        for (const expected of liveContinuation) {
          const played = await tapUntilChange(second.container, "the next owed piece");
          expectSameScreen(played, expected);
        }
      } finally {
        second.unmount();
      }
    },
  );

  // Field report (showcase, timed monologue room): a save at the pause before
  // a monologue resumed, and the tap into the speech froze on the thinking
  // row. On resume the speaker's reunion recall was still compacting in the
  // background lane; opening the speech flagged streaming, the reply-start
  // interrupt cancelled that compaction, and the cancelled recall re-queued
  // behind the idle gate — which the waiting monologue held shut for good.
  it(
    "resumes in front of a monologue while the speaker's reunion recall is still compacting",
    { timeout: 30000 },
    async () => {
      currentInk = MONOLOGUE_RESUME_INK;
      const first = mountPlayer();
      try {
        await waitForRest(first.container);
        await waitForSave(0, "the pause before the monologue");
        expect(project(first.container).lines).toEqual(["The coach steps up to the whiteboard."]);
        expect(project(first.container).continuePrompt).toBe(true);
      } finally {
        first.unmount();
      }

      memoryEnabled = true;
      const second = mountPlayer({ slot: "autosave" });
      try {
        await waitForRest(second.container);
        // Non-vacuity: the reunion recall really is mid-compaction, on the
        // cancellable lane, at the moment of the tap.
        await waitFor(() => expect(heldCompactions.size).toBe(1), { timeout: 10000 });
        expect(compactionCalls).toHaveLength(1);

        await tapUntilText(second.container, "Start slow, finish fast.");

        // The cancelled recall re-ran at once, uncancellable — the speech
        // waited for it instead of freezing behind it.
        expect(compactionCalls).toHaveLength(2);
        expect(compactionCalls[1].requestId).toBeUndefined();
        const monologuePrompt = llmPrompts.find((p) => p.includes("pep talk about pacing"));
        expect(monologuePrompt).toContain("You coached the player on the track before.");
      } finally {
        second.unmount();
      }
    },
  );

  // The same field report, rebuilt from the SHIPPED story: the real
  // _showcase.ink, entered at the timed monologue room (the only edit is the
  // opening divert). The app plays to the `...` pause and writes its own
  // autosave — the save the player loaded — then the resume taps into Vale's
  // speech while Vale's reunion compaction is in flight (the guide's already
  // finished). Regenerated every run, so it tracks the showcase as it changes.
  it(
    "showcase: resumes at the timed monologue room's pause and the speech still opens",
    { timeout: 40000 },
    async () => {
      // The showcase is a multi-file story: the main file plus its wings. The
      // opening divert is in the main file; the room is in a wing.
      const showcase = readStory("_showcase");
      expect(showcase.includes.problems).toEqual([]);
      expect(showcase.source).toMatch(/^-> start$/m);
      expect(
        showcase.includes.files.some((f) => /^=== monologue_room_timed ===$/m.test(f.content)),
      ).toBe(true);
      currentInk = showcase.source.replace(/^-> start$/m, "-> monologue_room_timed");
      currentIncludes = showcase.includes.files;
      const cast = { characterIds: ["guide", "aria_vale_base", "sarah_baker_base", "reyes_mendez_coach"] };

      const first = mountPlayer(undefined, cast);
      let saved: SaveSnapshot;
      try {
        await waitForRest(first.container);
        saved = parseSnapshot(await waitForSave(0, "the timed room's pause"));
      } finally {
        first.unmount();
      }
      // Non-vacuity: this is the field save's shape — at the pause in front of
      // the monologue, nothing of the speech on screen yet.
      expect(saved.current_knot).toBe("monologue_room_timed");
      expect(saved.presentation?.awaiting_continue).toBe(true);
      expect(saved.presentation?.current_line?.text).toContain("This one plays itself");

      memoryEnabled = true;
      holdCompactionFor = "Detective Vale";
      const second = mountPlayer({ slot: "autosave" }, cast);
      try {
        await waitForRest(second.container);
        await waitFor(() => expect(heldCompactions.size).toBe(1), { timeout: 15000 });
        expect(compactionCalls.at(-1)?.characterName).toBe("Detective Vale");

        await tapUntilText(second.container, "Those scuffs say someone left in a hurry.");

        const vale = compactionCalls.filter((c) => c.characterName === "Detective Vale");
        expect(vale).toHaveLength(2);
        expect(vale[1].requestId).toBeUndefined();
        const monologuePrompt = llmPrompts.find((p) => p.includes("quick, punchy aside"));
        expect(monologuePrompt).toContain("Detective Vale has met the player in this gallery before.");
      } finally {
        second.unmount();
      }
    },
  );

  it(
    "restores with STORY_STAT mirrors re-synced from disk — the permanent record wins over the snapshot",
    { timeout: 30000 },
    async () => {
      currentInk = STORY_STAT_INK;
      // At save time the record says 3 shifts under the name "Ward".
      statsOnDisk = { counters: { shifts: 3 }, texts: { cover_name: "Ward" } };
      const first = mountPlayer();
      try {
        await waitForRest(first.container);
        await waitForSave(0, "the hall settle with hydrated mirrors");
        // Non-vacuity: the snapshot's ink_state really carries the save-time
        // mirror values this test claims the restore must NOT trust. (Ink
        // serializes string values with a leading "^".)
        const snap = parseSnapshot(savedSlots[savedSlots.length - 1].json);
        expect(snap.ink_state).toContain('"_story_stat_cover_name":"^Ward"');
        expect(snap.ink_state).toContain('"_story_stat_shifts":3');
      } finally {
        first.unmount();
      }

      // Between save and load, other runs moved the permanent record: two
      // more shifts worked, and the run's ending cleared the cover name.
      statsOnDisk = { counters: { shifts: 5 }, texts: { cover_name: "" } };

      const second = mountPlayer({ slot: "autosave" });
      try {
        await waitForRest(second.container);
        // The restored session reads the CURRENT record, not the snapshot:
        // numeric mirror 3 → 5, text mirror "Ward" → "" (cleared stays
        // cleared — the exact guarantee string stats need for "ask once,
        // clear at the ending").
        clickChoice(second.container, "Check the ledger");
        await tapUntilText(second.container, "Shift 5 on the books.");
        expect(second.container.textContent).toContain("The name is gone.");
        expect(second.container.textContent).not.toContain("Ward");
      } finally {
        second.unmount();
      }
    },
  );
});

// --- Media persistence mode (# media_persistent:) across a restore --------

describe("media persistence mode across a restore (mounted)", () => {
  /** The picture on screen (null = none). */
  function picture(container: HTMLElement): string | null {
    return container.querySelector(".media-layer img.background-image")?.getAttribute("src") ?? null;
  }

  const LANTERN_URL = `asset://${LANTERN.path}`;

  /** Click a choice and wait for the next knot's text to settle. */
  async function walk(container: HTMLElement, choice: string, arrival: string): Promise<void> {
    clickChoice(container, choice);
    await tapUntilText(container, arrival);
    await waitForRest(container);
  }

  /** Play to the opening settle with the picture up, and leave one save of
   *  every kind there: checkpoint and autosave from the settle, slot_NN from
   *  the Save dialog. Returns the manual slot's name. */
  async function saveInGallery(mode: "on" | "off"): Promise<string> {
    currentInk = persistentMediaInk(mode);
    currentMedia = [LANTERN];
    const view = mountPlayer();
    try {
      await waitForRest(view.container);
      await waitFor(() => expect(savedSlots.map((s) => s.slot)).toContain("autosave"), {
        timeout: 10000,
      });
      expect(picture(view.container)).toBe(LANTERN_URL);
      await manualSave(view.container);
      return savedSlots[savedSlots.length - 1].slot;
    } finally {
      view.unmount();
    }
  }

  function savedIn(slot: string): SaveSnapshot {
    const hit = savedSlots.find((s) => s.slot === slot);
    if (!hit) throw new Error(`No ${slot} among: ${savedSlots.map((s) => s.slot).join(", ")}`);
    return parseSnapshot(hit.json);
  }

  it(
    "mode on: every kind of save carries it, and the picture stays up at the next knot",
    { timeout: 60000 },
    async () => {
      const manual = await saveInGallery("on");
      expect(manual).toMatch(/^slot_\d+$/);

      for (const slot of ["autosave", manual, "checkpoint_the_lantern"]) {
        expect(savedIn(slot).media, slot).toMatchObject({
          current_path: LANTERN_URL,
          persistent: true,
        });
        const view = mountPlayer({ slot });
        try {
          await waitForRest(view.container);
          expect(picture(view.container), `${slot}: restored`).toBe(LANTERN_URL);
          await walk(view.container, "Walk on", "The corridor is long.");
          expect(picture(view.container), `${slot}: after the knot change`).toBe(LANTERN_URL);
        } finally {
          view.unmount();
        }
      }
    },
  );

  it("mode off: the restored picture clears at the next knot", { timeout: 30000 }, async () => {
    await saveInGallery("off");
    expect(savedIn("autosave").media?.persistent).toBe(false);

    const view = mountPlayer({ slot: "autosave" });
    try {
      await waitForRest(view.container);
      expect(picture(view.container)).toBe(LANTERN_URL);
      await walk(view.container, "Walk on", "The corridor is long.");
      expect(picture(view.container)).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it(
    "mode on, resumed: `# media_persistent: false` still turns it off",
    { timeout: 30000 },
    async () => {
      await saveInGallery("on");
      const view = mountPlayer({ slot: "autosave" });
      try {
        await waitForRest(view.container);
        await walk(view.container, "Walk on", "The corridor is long.");
        // The entry clear runs before this knot's own tags, so the picture is
        // still up in the knot that turns the mode off, and goes at the next.
        await walk(view.container, "Turn the lamp down", "The flame sinks to nothing.");
        expect(picture(view.container)).toBe(LANTERN_URL);
        await walk(view.container, "Leave", "The street is empty.");
        expect(picture(view.container)).toBeNull();
      } finally {
        view.unmount();
      }
    },
  );

  it(
    "older saves (`persistent: false`, or no such field) load with the mode off",
    { timeout: 40000 },
    async () => {
      // The picture and the story are the mode-on ones, so only the saved
      // field can decide what happens at the knot change.
      await saveInGallery("on");
      const saved = savedIn("autosave");
      const { persistent: _dropped, ...withoutField } = saved.media!;
      const older: Record<string, unknown> = {
        slot_08: { ...saved.media, persistent: false },
        slot_09: withoutField,
      };
      for (const [slot, media] of Object.entries(older)) {
        savedSlots.push({ slot, json: JSON.stringify({ ...saved, media }) });
        const view = mountPlayer({ slot });
        try {
          await waitForRest(view.container);
          expect(picture(view.container), `${slot}: restored`).toBe(LANTERN_URL);
          await walk(view.container, "Walk on", "The corridor is long.");
          expect(picture(view.container), `${slot}: after the knot change`).toBeNull();
        } finally {
          view.unmount();
        }
      }
    },
  );
});

// --- Save provenance (which story/engine versions produced a save) --------

/** save_system warning rows in the Transparency Pane. */
function saveWarnings(): string[] {
  return get(transparencyLogs)
    .filter((e) => e.source === "save_system" && e.severity === "warning")
    .map((e) => e.message);
}

/** Play to the opening choice settle and return the autosave the app wrote. */
async function captureOpeningSave(): Promise<SaveSnapshot> {
  const first = mountPlayer();
  try {
    await waitForRest(first.container);
    return parseSnapshot(await waitForSave(0, "the opening choice settle"));
  } finally {
    first.unmount();
  }
}

/** Mount a resume that must END on the error screen; returns its text. */
async function resumeExpectingError(slot: string): Promise<string> {
  const view = mountPlayer({ slot });
  try {
    await waitFor(() => expect(view.container.querySelector(".error-screen")).not.toBeNull(), {
      timeout: 10000,
    });
    return norm(view.container.querySelector(".error-screen")!.textContent);
  } finally {
    view.unmount();
  }
}

describe("save provenance (mounted)", () => {
  it(
    "records the versions block, and loads a save from a changed story with a yellow pane row",
    { timeout: 30000 },
    async () => {
      storyVersion = "1";
      const saved = await captureOpeningSave();
      const hashAtSave = storyHash();

      // Every snapshot carries its provenance.
      expect(saved.save_version).toBe("1");
      expect(saved.versions).toMatchObject({
        inkjs: "2.3.2",
        ink_save_state: 10,
        story_version: "1",
        story_hash: hashAtSave,
      });
      expect(JSON.parse(saved.ink_state).inkSaveVersion).toBe(saved.versions!.ink_save_state);

      // An old save on disk (no versions block) — must load with no warning.
      const legacy = { ...saved } as SaveSnapshot;
      delete legacy.versions;
      savedSlots.push({ slot: "slot_06", json: JSON.stringify(legacy) });

      // The author edits the story and bumps _version.
      currentInk = `${CHOICE_SETTLE_INK}\n// An author's later edit.\n`;
      storyVersion = "2";
      expect(storyHash()).not.toBe(hashAtSave);

      transparencyLogs.set([]);
      const writesBefore = savedSlots.length;
      const second = mountPlayer({ slot: "autosave" });
      try {
        await waitForRest(second.container);
        // Still loads, onto the same screen...
        expect(project(second.container).choices).toEqual(["Go left", "Go right"]);
        // ...with one warning naming both versions.
        const warnings = saveWarnings().filter((m) => m.includes("Story changed since this save"));
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("saved v1");
        expect(warnings[0]).toContain("now v2");
      } finally {
        second.unmount();
      }
      // The load itself wrote nothing over the save.
      expect(savedSlots.slice(writesBefore).map((s) => s.slot)).not.toContain("slot_06");

      transparencyLogs.set([]);
      const third = mountPlayer({ slot: "slot_06" });
      try {
        await waitForRest(third.container);
        expect(project(third.container).choices).toEqual(["Go left", "Go right"]);
        expect(saveWarnings()).toEqual([]);
      } finally {
        third.unmount();
      }
    },
  );

  it(
    "refuses a save from a newer engine before any load attempt, leaving the save untouched",
    { timeout: 30000 },
    async () => {
      const saved = await captureOpeningSave();
      const future: SaveSnapshot = {
        ...saved,
        versions: { ...saved.versions!, ink_save_state: 99, app: "9.9.9" },
      };
      const futureJson = JSON.stringify(future);
      savedSlots.push({ slot: "slot_07", json: futureJson });
      const writesBefore = savedSlots.length;

      const text = await resumeExpectingError("slot_07");
      expect(text).toContain("made by a newer version of Agentic Story");
      expect(text).toContain("ink save format 99");
      expect(text).toContain("The save file was not changed.");
      // No write of any kind happened, and the slot's bytes are identical.
      expect(savedSlots.length).toBe(writesBefore);
      expect(savedSlots.find((s) => s.slot === "slot_07")!.json).toBe(futureJson);

      // Same for a save played under a newer Agentic Ink schema than this
      // build's maximum (the mocked story reports 1.7).
      const newerSchemaJson = JSON.stringify({
        ...saved,
        versions: { ...saved.versions!, story_schema: "1.9", effective_schema: "1.9" },
      });
      savedSlots.push({ slot: "slot_10", json: newerSchemaJson });
      const schemaText = await resumeExpectingError("slot_10");
      expect(schemaText).toContain("Agentic Ink 1.9");
      expect(schemaText).toContain("supports up to Agentic Ink 1.7");
      expect(savedSlots.length).toBe(writesBefore + 1);
      expect(savedSlots.find((s) => s.slot === "slot_10")!.json).toBe(newerSchemaJson);
    },
  );

  it(
    "says the story was updated when a changed story's save no longer loads",
    { timeout: 30000 },
    async () => {
      const saved = await captureOpeningSave();
      // A state inkjs rejects outright.
      const broken = { ...saved, ink_state: "{}" };
      savedSlots.push({
        slot: "slot_08",
        json: JSON.stringify({ ...broken, versions: { ...saved.versions!, story_hash: "test:older" } }),
      });
      savedSlots.push({ slot: "slot_09", json: JSON.stringify(broken) });
      const writesBefore = savedSlots.length;

      const changed = await resumeExpectingError("slot_08");
      expect(changed).toContain("This story was updated since this save was made");
      expect(changed).toContain("The save file was not changed.");

      // Same broken state, story unchanged: the plain engine error, no claim
      // that the story moved.
      const unchanged = await resumeExpectingError("slot_09");
      expect(unchanged).not.toContain("story was updated");
      expect(unchanged).toContain("ink save format incorrect");

      expect(savedSlots.length).toBe(writesBefore);
    },
  );
});
