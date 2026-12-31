// Mounted boundary test: every line SHOWN to the player reaches memory, under
// the scene it was said in — and a line that was not shown never does.
//
// The rule: a character's
// line or the player's own, not opted out with `# no_memory: true` /
// `# memory_store: off`, is written to `story.mv2` and to every witness's
// store once it has been shown in full. This test mounts the real StoryPlayer
// with an open memory session and asserts the ORDERED `store_dialogue` calls
// for each kind of line:
//
//   - a speak-once beat, an authored quoted line, a choice click;
//   - a beat that runs into another knot before it generates — it is stored
//     under ITS OWN knot's `# no_memory:` and `# room:`, in both directions
//     (a flashback beat stays out; a normal beat is not dropped by the
//     opted-out knot the walk reached);
//   - every monologue line: generated statement, verbatim mark, the player's
//     interjection and the acknowledgment — in the order they were said;
//   - a typed line and its reply — and a reply cut off by a choice pick while
//     it is still typing, which is never stored.
//
// Every other mounted *Pattern test returns null for open_memory_session, so
// all memory writes are skipped there; this is the one that watches them.

import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

const CAST = `
/*
CHARACTERS:
  guide:
    description: A museum guide.
  vendor:
    description: A shopkeeper.
*/
`;

// Beats, authored prose, choices — and two beats that generate only after
// the walk has crossed into another knot (speak-once, no \`...\`, a destination
// with content before its choices).
const SCENES_INK = `${CAST}
-> lobby

=== lobby ===
# speaker: guide
# room: guide, vendor
# max_exchanges: 0
# beat: Welcome the visitor.
...
The lobby is quiet.
"Mind the wet floor."
+ [Go on] -> flashback

=== flashback ===
# speaker: guide
# room: guide, vendor
# no_memory: true
# max_exchanges: 0
# beat: FLASHBACK the fire.
-> archive

=== archive ===
# speaker: guide
# room: guide, vendor
# max_exchanges: 0
# beat: Describe the archive.
-> dream

=== dream ===
# no_memory: true
The room dissolves.
+ [Wake] -> END
`;

// A quoted line in a knot with no speaker, shown only after the walk has
// reached a knot that has one.
const UNSPOKEN_QUOTE_INK = `${CAST}
-> street

=== street ===
"Hey, you!"
-> desk

=== desk ===
# speaker: guide
The guide looks up.
+ [Wave] -> END
`;

const MONOLOGUE_INK = `${CAST}
-> speech

=== speech ===
# speaker: guide
# type: monologue
# max_interrupts: 1
# mark: Explain the first rule
# mark: "Never touch the glass."
...
+ [Done] -> END
`;

// The reply the player walks out on: its first words arrive at once, the rest
// (and the stream's completion) only after SLOW_REPLY_MS.
const REPLY_OPENING = "It is a long story";
const REPLY_REST = " and I am going to tell all of it, starting in the cellar.";
const SLOW_REPLY_MS = 1200;

// `outside` ends on a choice, not END: the story is still running when the
// abandoned reply finishes, so only the supersede keeps it off the record.
// The opening prose line makes the conversation a within-knot continuation —
// the shape in which the buttons stay live while a reply streams.
const CONVERSATION_INK = `${CAST}
-> talk

=== talk ===
A small office.
# speaker: guide
# max_exchanges: 3
# show_choices: always
# beat: Ask what they want.
+ [Leave] -> outside

=== outside ===
Rain on the steps.
+ [Wait] -> outside
`;

let currentInk = SCENES_INK;
const invokes: Array<{ cmd: string; args?: Record<string, unknown> }> = [];

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();
function emitEvent(name: string, payload: unknown) {
  for (const cb of eventListeners.get(name) ?? []) cb({ payload });
}

/** The scripted model: what each prompt gets back. */
function replyTo(prompt: string): string {
  if (prompt.includes("Welcome the visitor")) return "Welcome in.";
  if (prompt.includes("FLASHBACK")) return "The fire took everything.";
  if (prompt.includes("Describe the archive")) return "Rows of ledgers.";
  if (prompt.includes("🗣 MONOLOGUE")) return "1. Rule one is patience.\n2. Never touch the glass.";
  if (prompt.includes("🧑 Player interjected")) return "Because I said so.";
  if (prompt.includes("Ask what they want") && !prompt.includes("tell me a secret")) {
    return "What do you want?";
  }
  return "Unexpected streamed request.";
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
    invokes.push({ cmd, args });
    switch (cmd) {
      case "get_story":
        return {
          id: "memory_write",
          path: "/stories/memory_write",
          ink_path: "/stories/memory_write/memory_write.ink",
          ink_content: currentInk,
          media: [],
          metadata: {
            title: "Memory Write Pattern",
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
      case "ensure_story_cast": {
        const slots = (args?.slots as Array<{ slot: string }>) ?? [];
        return slots.map((s) => ({
          slot: s.slot,
          outcome: "created",
          path: `/stories/memory_write/characters/${s.slot}/${s.slot}.toml`,
        }));
      }
      case "get_character": {
        const id = args?.id as string;
        // Display names differ from the slot ids on purpose: a frame's
        // speaker is the NAME, its witnesses are the store ids.
        const name = id === "guide" ? "Mara" : id === "vendor" ? "Tobin" : null;
        if (!name) throw new Error(`Character not found: ${id}`);
        return {
          id,
          path: `/stories/memory_write/characters/${id}`,
          definition_path: `/stories/memory_write/characters/${id}/${id}.toml`,
          definition: { name, personality: "Generated." },
          images: [],
        };
      }
      case "get_current_settings":
        return { llm: { predictive_generation: false }, ui: undefined };
      case "ensure_dialogue_slots":
        return {
          dialogue_slot_base: 3,
          dialogue_slot_count: 2,
          n_parallel: 5,
          relaunched: false,
          max_character_slots: 4,
        };
      case "open_memory_session":
        return "session-1";
      case "store_dialogue":
        return 0;
      case "stream_completion": {
        const requestId = args?.requestId as string;
        if (String(args?.prompt ?? "").includes("tell me a secret")) {
          // A slow reply: the opening words type at once; the model keeps
          // going and finishes later — whether or not anyone is still there.
          const full = JSON.stringify({ dialogue: REPLY_OPENING + REPLY_REST });
          setTimeout(() => {
            emitEvent("llm-stream-token", {
              requestId,
              token: `{"dialogue": "${REPLY_OPENING}`,
              tokenIndex: 0,
            });
          }, 20);
          setTimeout(() => {
            emitEvent("llm-stream-token", { requestId, token: `${REPLY_REST}"}`, tokenIndex: 1 });
            emitEvent("llm-stream-done", {
              requestId,
              fullText: full,
              tokenCount: 20,
              durationMs: SLOW_REPLY_MS,
              timeToFirstTokenMs: 5,
            });
          }, SLOW_REPLY_MS);
          return null;
        }
        const text = JSON.stringify({ dialogue: replyTo(String(args?.prompt ?? "")) });
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: text, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: text,
            tokenCount: 8,
            durationMs: 20,
            timeToFirstTokenMs: 5,
          });
        }, 20);
        return null;
      }
      case "simple_completion":
        return '{"goal_achieved": false}';
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

import StoryPlayer from "./StoryPlayer.svelte";

interface Stored {
  type: string;
  speaker?: string;
  text: string;
  inputMode?: string;
  addressee?: string;
  witnesses: string[];
}

/** Every memory write so far, in call order. */
function stored(): Stored[] {
  return invokes
    .filter((i) => i.cmd === "store_dialogue")
    .map((i) => {
      const d = i.args?.dialogue as Record<string, string | undefined>;
      return {
        type: d.type!,
        speaker: d.speaker,
        text: d.text!,
        inputMode: d.inputMode,
        addressee: d.addressee,
        witnesses: i.args?.witnesses as string[],
      };
    });
}
const storedTexts = () => stored().map((s) => s.text);

function tap(container: HTMLElement): void {
  container.querySelector<HTMLElement>("[data-story-player]")!.click();
}

async function tapUntil(container: HTMLElement, predicate: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out tapping toward: ${what}\nlast: ${JSON.stringify(container.textContent)}`);
    }
    tap(container);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const hasText = (container: HTMLElement, text: string) => () =>
  (container.textContent ?? "").includes(text);

function choice(container: HTMLElement, label: string): HTMLElement | null {
  return (
    Array.from(container.querySelectorAll<HTMLElement>(".choices .choice-button")).find(
      (b) => b.textContent?.trim() === label
    ) ?? null
  );
}

async function mount(ink: string) {
  currentInk = ink;
  invokes.length = 0;
  const view = render(StoryPlayer, {
    storyId: "memory_write",
    characterIds: ["", ""],
    onExit: vi.fn(),
  });
  await waitFor(() => expect(view.container.querySelector(".loading")).toBeNull(), { timeout: 10000 });
  await waitFor(() => expect(invokes.some((i) => i.cmd === "open_memory_session")).toBe(true), {
    timeout: 10000,
  });
  return view;
}

const ROOM = ["player", "guide", "vendor"];

beforeEach(() => {
  eventListeners.clear();
});

describe("every shown line reaches memory, under its own scene (mounted)", () => {
  it(
    "beats, quoted prose and choices are stored; a beat is stored under the knot it was written in",
    { timeout: 40000 },
    async () => {
      const { container, unmount } = await mount(SCENES_INK);
      try {
        // The speak-once beat is stored once it has been shown.
        await waitFor(() => expect(storedTexts()).toEqual(["Welcome in."]), { timeout: 10000 });

        // Tap past the `...`: narration, then a quoted line under the guide.
        await tapUntil(container, () => choice(container, "Go on") !== null, "the lobby choices");
        await waitFor(
          () => expect(storedTexts()).toEqual(["Welcome in.", "Mind the wet floor."]),
          { timeout: 10000 }
        );

        choice(container, "Go on")!.click();

        // flashback (no_memory) → archive (normal) → dream (no_memory): both
        // speak-once beats generate only after the walk has reached `dream`.
        await waitFor(() => expect(choice(container, "Wake")).not.toBeNull(), { timeout: 15000 });
        await waitFor(() => expect(hasText(container, "Rows of ledgers.")()).toBe(true), {
          timeout: 15000,
        });

        // Both beats were generated and shown; only the one whose OWN knot
        // allowed it was stored, with the room of its own knot (the knot the
        // walk stopped in has no # room: and is opted out).
        expect(
          invokes.filter((i) => i.cmd === "stream_completion").map((i) => String(i.args?.prompt)).some((p) => p.includes("FLASHBACK"))
        ).toBe(true);
        await waitFor(() => expect(storedTexts()).toContain("Rows of ledgers."), { timeout: 10000 });
        expect(stored()).toEqual([
          { type: "Exact", speaker: "Mara", text: "Welcome in.", inputMode: undefined, addressee: "player", witnesses: ROOM },
          // Authored quoted prose: the speaker said it, word for word, no marks.
          { type: "Exact", speaker: "Mara", text: "Mind the wet floor.", inputMode: undefined, addressee: "player", witnesses: ROOM },
          { type: "PlayerInput", speaker: undefined, text: "Go on", inputMode: "choice", addressee: "Mara", witnesses: ROOM },
          { type: "Exact", speaker: "Mara", text: "Rows of ledgers.", inputMode: undefined, addressee: "player", witnesses: ROOM },
        ]);
        // Never stored: narration, and the flashback beat (# no_memory: true
        // on ITS knot — the old code read the tags of the knot it landed in).
        expect(storedTexts()).not.toContain("The lobby is quiet.");
        expect(storedTexts()).not.toContain("The fire took everything.");

        // A choice clicked in an opted-out knot is not stored either.
        choice(container, "Wake")!.click();
        await waitFor(() => expect(invokes.some((i) => i.cmd === "finalize_memory_session")).toBe(true), {
          timeout: 10000,
        });
        expect(storedTexts()).not.toContain("Wake");
        expect(storedTexts()).not.toContain("The room dissolves.");
        expect(stored()).toHaveLength(4);

        // Both characters witnessed stored lines → both get the session outcome.
        const finalize = invokes.find((i) => i.cmd === "finalize_memory_session")!;
        expect([...(finalize.args?.participants as string[])].sort()).toEqual(["guide", "vendor"]);
      } finally {
        unmount();
      }
    }
  );

  it(
    "a quoted line nobody is speaking is not handed to the next knot's speaker",
    { timeout: 40000 },
    async () => {
      const { container, unmount } = await mount(UNSPOKEN_QUOTE_INK);
      try {
        // Both lines are on screen, shown as one block in the knot with a speaker…
        await waitFor(() => expect(choice(container, "Wave")).not.toBeNull(), { timeout: 10000 });
        expect(hasText(container, "Hey, you!")()).toBe(true);
        expect(hasText(container, "The guide looks up.")()).toBe(true);
        // …and the quote, written where there was no speaker, is nobody's line.
        expect(stored()).toEqual([]);

        choice(container, "Wave")!.click();
        await waitFor(() => expect(storedTexts()).toEqual(["Wave"]), { timeout: 10000 });
      } finally {
        unmount();
      }
    }
  );

  it(
    "a monologue stores every line as it is shown: statements, verbatim marks, the interjection and its answer",
    { timeout: 40000 },
    async () => {
      const { container, unmount } = await mount(MONOLOGUE_INK);
      try {
        // Statement 1 (generated) is stored the moment it has been shown —
        // not at the next tap.
        await waitFor(() => expect(storedTexts()).toEqual(["Rule one is patience."]), { timeout: 10000 });

        // Interject: the player's own words, then the acknowledgment.
        const input = container.querySelector<HTMLInputElement>(".input-area input.text-input");
        expect(input).not.toBeNull();
        await fireEvent.input(input!, { target: { value: "why?" } });
        const send = container.querySelector<HTMLButtonElement>(".input-area button.send-button");
        await waitFor(() => expect(send!.disabled).toBe(false), { timeout: 5000 });
        await fireEvent.click(send!);
        await waitFor(
          () => expect(storedTexts()).toEqual(["Rule one is patience.", "why?", "Because I said so."]),
          { timeout: 10000 }
        );

        // Tap on: the verbatim mark prints and is stored word for word.
        await tapUntil(container, hasText(container, "Never touch the glass."), "the verbatim mark");
        await waitFor(() => expect(storedTexts()).toContain("Never touch the glass."), { timeout: 10000 });

        // End the speech and leave.
        await tapUntil(container, () => choice(container, "Done") !== null, "choices after the speech");
        choice(container, "Done")!.click();
        await waitFor(() => expect(storedTexts()).toContain("Done"), { timeout: 10000 });

        const speech = ["player", "guide"];
        expect(stored()).toEqual([
          { type: "Exact", speaker: "Mara", text: "Rule one is patience.", inputMode: undefined, addressee: "player", witnesses: speech },
          { type: "PlayerInput", speaker: undefined, text: "why?", inputMode: "keyboard", addressee: "Mara", witnesses: speech },
          { type: "Exact", speaker: "Mara", text: "Because I said so.", inputMode: undefined, addressee: "player", witnesses: speech },
          { type: "Exact", speaker: "Mara", text: "Never touch the glass.", inputMode: undefined, addressee: "player", witnesses: speech },
          { type: "PlayerInput", speaker: undefined, text: "Done", inputMode: "choice", addressee: "Mara", witnesses: speech },
        ]);
      } finally {
        unmount();
      }
    }
  );

  it(
    "a typed line is stored when sent; a reply cut off by a choice pick while it types is never stored",
    { timeout: 40000 },
    async () => {
      const { container, unmount } = await mount(CONVERSATION_INK);
      try {
        // Prose first; a tap generates the conversation's opener beneath it.
        await waitFor(() => expect(hasText(container, "A small office.")()).toBe(true), { timeout: 10000 });
        await tapUntil(container, () => storedTexts().length > 0, "the opener");
        expect(storedTexts()).toEqual(["What do you want?"]);

        const input = await waitFor(
          () => {
            const el = container.querySelector<HTMLInputElement>("input.text-input");
            expect(el).not.toBeNull();
            return el!;
          },
          { timeout: 10000 }
        );
        await fireEvent.input(input, { target: { value: "tell me a secret" } });
        const send = container.querySelector<HTMLButtonElement>("button.send-button");
        await waitFor(() => expect(send!.disabled).toBe(false), { timeout: 5000 });
        await fireEvent.click(send!);

        // The player's line is on the record at once.
        await waitFor(
          () => expect(storedTexts()).toEqual(["What do you want?", "tell me a secret"]),
          { timeout: 10000 }
        );

        // The reply's opening words are on screen; the rest is still coming…
        await waitFor(() => expect(hasText(container, REPLY_OPENING)()).toBe(true), { timeout: 10000 });
        expect(hasText(container, "starting in the cellar")()).toBe(false);

        // …and the player leaves mid-line.
        choice(container, "Leave")!.click();
        await waitFor(() => expect(hasText(container, "Rain on the steps.")()).toBe(true), {
          timeout: 10000,
        });
        // Let the abandoned reply finish generating behind the new scene.
        await new Promise((r) => setTimeout(r, SLOW_REPLY_MS + 500));

        // Stored: the opener, the typed line, the choice. Never the reply —
        // it was not shown, however much of it was generated.
        expect(stored().map((s) => [s.type, s.inputMode, s.text])).toEqual([
          ["Exact", undefined, "What do you want?"],
          ["PlayerInput", "keyboard", "tell me a secret"],
          ["PlayerInput", "choice", "Leave"],
        ]);
        // And it did not leak into the scene the player moved to.
        expect(hasText(container, "starting in the cellar")()).toBe(false);
      } finally {
        unmount();
      }
    }
  );
});
