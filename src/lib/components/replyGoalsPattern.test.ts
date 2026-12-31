// Mounted interaction proof for Agentic Ink 1.15: conversation goals —
// `# on_reply: decide` on a conversation beat, with `# option:` goals.
//
// The shape under test is the one authors write: ONE open conversation with
// a reply budget, a list of goals, and a stitch per goal that plays its own
// beat (stats, media, a reveal) and diverts back. To the player it is one
// continuous talk; to the author each goal is a deliberate scene.
//
// What this pins, through the real StoryPlayer:
//  1. A line that meets no goal gets the ordinary reply.
//  2. A line that meets a goal is answered by the goal's stitch INSTEAD — no
//     ordinary reply, no new opening line when the stitch diverts back; the
//     input reopens, the reply counter carries on, earlier lines stay up.
//  3. A stitch that guards itself out (a second compliment) speaks nothing,
//     so the line still gets its ordinary reply.
//  4. What a stitch sets ($var$ in the conversation beat) rides every later
//     reply — the facts stay for as long as the author keeps them.
//  5. A goal in another knot ends the conversation.
//  6. The hard cut still closes the conversation — also when the last
//     allowed line met a goal (the stitch answers, then the cut).
// Engine-level tag + step-boundary lock: src/lib/conformance/onReply.test.ts.

import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

// jsdom has no WebAudio (same shim as rulesQAPattern).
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

const GOALS_INK = `
VAR shop_notes = ""
-> greet

=== greet ===
# speaker: host
# max_exchanges: 0
# beat: GREETBEAT greet the customer.
-> counter

=== counter ===
-> chat

= chat
# speaker: host
# type: conversation
# max_exchanges: 4
# after_exchanges: 4 -> closing
# on_reply: decide
# option: buy, says they want to buy something -> shop
# option: praise, says something nice about the store -> praised
# option: drinks, asks about the drinks -> about_drinks
# beat: CHATBEAT small talk across the counter. $shop_notes$

+ [I want to buy something] -> shop

= praised
{ praised > 1: -> chat }
# speaker: host
# max_exchanges: 0
# beat: PRAISEBEAT show a little pride.
-> chat

= about_drinks
~ shop_notes = "DRINKNOTES cola is three dollars."
# speaker: host
# max_exchanges: 0
# beat: DRINKBEAT answer about the drinks. $shop_notes$
-> chat

= closing
# speaker: host
# max_exchanges: 0
# beat: CLOSEBEAT ask if they are going to buy something.

+ [I want to buy something] -> shop

=== shop ===
Rung up.
-> END
`;

// The feature-tour room's shape (stories/_showcase, Conversation Goals Room):
// a narrator note and a `...` BEFORE the conversation, so the conversation
// beat speaks its own opening line; once-per-visit scenes guarded by a flag;
// each scene ADDING its facts to the notes the conversation beat carries;
// and a hard-cut stitch that pauses, then recaps in prose.
const CASE_INK = `
VAR case_victim = "VICTIMFACTS Otto ran the shop."
VAR case_theory = "THEORYFACTS it was someone he knew."
VAR case_notes = ""
VAR told_victim = false
VAR told_theory = false
VAR case_scenes = 0
-> room

=== room ===
~ case_notes = ""
[NOTE you can ask about the victim or the theory.]
...
-> talk

= talk
# speaker: host
# type: conversation
# max_exchanges: 5
# after_exchanges: 5 -> time_up
# on_reply: decide
# option: victim, asks about the victim -> about_victim
# option: theory, asks what the detective thinks happened -> own_theory
# beat: TALKBEAT think the case through with them. $case_notes$

+ [Enough of the case] -> left

= about_victim
{ told_victim: -> talk }
~ told_victim = true
~ case_scenes = case_scenes + 1
~ case_notes = case_notes + " " + case_victim
# speaker: host
# max_exchanges: 0
# beat: VICTIMBEAT tell them about the victim. $case_victim$
-> talk

= own_theory
{ told_theory: -> talk }
~ told_theory = true
~ case_scenes = case_scenes + 1
~ case_notes = case_notes + " " + case_theory
# speaker: host
# max_exchanges: 0
# beat: THEORYBEAT say what you think happened. $case_theory$
-> talk

= time_up
# speaker: host
# max_exchanges: 0
# beat: TIMEUPBEAT close the file.
...
[RECAP you set off {case_scenes} of its 2 written scenes.]
+ [Back to the wing] -> left

=== left ===
Left the room.
-> END
`;

/** Which story the mounted player loads (get_story). */
let activeInk = GOALS_INK;

type Listener = (event: { payload: unknown }) => void;
const eventListeners = new Map<string, Set<Listener>>();
function emitEvent(name: string, payload: unknown) {
  for (const cb of eventListeners.get(name) ?? []) cb({ payload });
}

/** Every generation prompt, in order, tagged by what it produced. */
let generations: { line: string; prompt: string }[] = [];
/** Every line the goal judge was asked about. */
let judged: string[] = [];
let chatReplies = 0;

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
          id: "reply_goals",
          path: "/reply_goals",
          ink_path: "/reply_goals/story.ink",
          ink_content: activeInk,
          media: [],
          metadata: {
            title: "Reply Goals",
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
          definition: { name: "Host", personality: "A friendly shopkeeper." },
          images: [],
        };
      case "get_current_settings":
        return { llm: { predictive_generation: false }, ui: undefined };
      case "ensure_dialogue_slots":
        return {
          dialogue_slot_base: 3,
          dialogue_slot_count: 1,
          n_parallel: 4,
          relaunched: false,
          max_character_slots: 4,
        };
      case "stream_completion": {
        const requestId = args?.requestId as string;
        const prompt = String(args?.prompt ?? "");
        // Which beat is driving this generation decides the line. A goal
        // stitch's prompt carries its own beat; the conversation's opening
        // line or an ordinary reply carries CHATBEAT.
        const line = prompt.includes("PRAISEBEAT")
          ? "Praise reaction."
          : prompt.includes("DRINKBEAT")
            ? "Drink answer."
            : prompt.includes("CLOSEBEAT")
              ? "Closing line."
              : prompt.includes("GREETBEAT")
                ? "Greeting line."
                : prompt.includes("VICTIMBEAT")
                  ? "Victim scene."
                  : prompt.includes("THEORYBEAT")
                    ? "Theory scene."
                    : prompt.includes("TIMEUPBEAT")
                      ? "Time up line."
                      : `Chat reply ${++chatReplies}.`;
        generations.push({ line, prompt });
        const text = JSON.stringify({ dialogue: line });
        setTimeout(() => {
          emitEvent("llm-stream-token", { requestId, token: text, tokenIndex: 0 });
          emitEvent("llm-stream-done", {
            requestId,
            fullText: text,
            tokenCount: 5,
            durationMs: 40,
            timeToFirstTokenMs: 10,
          });
        }, 40);
        return null;
      }
      case "simple_completion": {
        // The goal judge: the label depends only on the player's line.
        const prompt = String(args?.prompt ?? "");
        const said = prompt.match(/Player's line: (.*)/)?.[1];
        if (said === undefined) return "ok";
        judged.push(said);
        if (said.includes("love this store")) return "praise";
        if (said.includes("drinks")) return "drinks";
        if (said.includes("hotdog")) return "buy";
        if (said.includes("victim")) return "victim";
        if (said.includes("you think")) return "theory";
        return "no_goal";
      }
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

import StoryPlayer from "./StoryPlayer.svelte";

function mount() {
  const view = render(StoryPlayer, { storyId: "reply_goals", characterId: "host", onExit: vi.fn() });
  return view;
}

const turnReady = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>("button.send-button")?.dataset.turnReady === "true";

async function say(container: HTMLElement, line: string) {
  await waitFor(() => expect(turnReady(container)).toBe(true), { timeout: 10000 });
  const input = container.querySelector<HTMLInputElement>("input.text-input")!;
  await fireEvent.input(input, { target: { value: line } });
  await fireEvent.click(container.querySelector<HTMLButtonElement>("button.send-button")!);
}

const shows = (container: HTMLElement, text: string) =>
  waitFor(() => expect(container.textContent).toContain(text), { timeout: 10000 });

const lines = () => generations.map((g) => g.line);

beforeEach(() => {
  generations = [];
  judged = [];
  chatReplies = 0;
  activeInk = GOALS_INK;
});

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

describe("conversation goals — # on_reply: decide (mounted)", () => {
  it("a goal's stitch answers the line and the conversation carries on", { timeout: 60000 }, async () => {
    const { container, unmount } = mount();
    try {
      // The greeting is the opening line; the conversation adds none of its own.
      await shows(container, "Greeting line.");
      await waitFor(() => expect(turnReady(container)).toBe(true), { timeout: 10000 });
      expect(container.textContent).toContain("4 replies left");
      expect(lines()).toEqual(["Greeting line."]);

      // 1. No goal met: the ordinary reply.
      await say(container, "just looking around");
      await shows(container, "Chat reply 1.");
      await waitFor(() => expect(turnReady(container)).toBe(true), { timeout: 10000 });
      expect(container.textContent).toContain("3 replies left");

      // 2. A goal met: its stitch answers INSTEAD of the ordinary reply.
      await say(container, "I love this store");
      await shows(container, "Praise reaction.");
      await waitFor(() => expect(turnReady(container)).toBe(true), { timeout: 10000 });
      expect(lines()).toEqual(["Greeting line.", "Chat reply 1.", "Praise reaction."]);
      // One continuous talk: the count carried on, earlier lines are still up.
      expect(container.textContent).toContain("2 replies left");
      expect(container.textContent).toContain("Chat reply 1.");
      expect(container.textContent).toContain("just looking around");
      expect(container.textContent).toContain("I love this store");
      expect(container.textContent).toContain("I want to buy something");

      // 3. The stitch guards itself the second time: nothing spoken there, so
      //    the line gets the ordinary reply — and still counts.
      await say(container, "seriously, I love this store");
      await shows(container, "Chat reply 2.");
      await waitFor(() => expect(turnReady(container)).toBe(true), { timeout: 10000 });
      expect(lines()).toEqual(["Greeting line.", "Chat reply 1.", "Praise reaction.", "Chat reply 2."]);
      expect(container.textContent).toContain("Last reply");

      // 6. The last allowed line: the hard cut closes the conversation.
      await say(container, "anyway");
      await shows(container, "Closing line.");
      await waitFor(() => expect(container.querySelector("input.text-input")).toBeNull(), { timeout: 10000 });
      expect(container.textContent).toContain("I want to buy something");
      expect(lines().at(-1)).toBe("Closing line.");

      // Every typed line went past the judge, once.
      expect(judged).toEqual([
        "just looking around",
        "I love this store",
        "seriously, I love this store",
        "anyway",
      ]);
    } finally {
      unmount();
    }
  });

  it("what a goal's stitch sets rides the replies that follow", { timeout: 60000 }, async () => {
    const { container, unmount } = mount();
    try {
      await shows(container, "Greeting line.");
      await say(container, "what drinks do you have");
      await shows(container, "Drink answer.");
      // The stitch's own prompt carried the facts for that one answer.
      expect(generations.at(-1)!.prompt).toContain("DRINKNOTES");
      // The opening never knew them.
      expect(generations[0].prompt).not.toContain("DRINKNOTES");

      // Follow-ups that meet no goal: the facts are still in the beat.
      for (const [i, followUp] of ["which one is your favorite", "is it cold"].entries()) {
        await say(container, followUp);
        await shows(container, `Chat reply ${i + 1}.`);
        const reply = generations.at(-1)!;
        expect(reply.line).toBe(`Chat reply ${i + 1}.`);
        expect(reply.prompt).toContain("CHATBEAT");
        expect(reply.prompt).toContain("DRINKNOTES");
      }
    } finally {
      unmount();
    }
  });

  it("a goal in another knot ends the conversation", { timeout: 60000 }, async () => {
    const { container, unmount } = mount();
    try {
      await shows(container, "Greeting line.");
      await say(container, "give me a hotdog");
      await shows(container, "Rung up.");
      expect(container.querySelector("input.text-input")).toBeNull();
      expect(lines()).toEqual(["Greeting line."]);
    } finally {
      unmount();
    }
  });

  it("a goal met on the last allowed line: the stitch answers, then the hard cut", { timeout: 60000 }, async () => {
    const { container, unmount } = mount();
    try {
      await shows(container, "Greeting line.");
      for (const [i, line] of ["one", "two", "three"].entries()) {
        await say(container, line);
        await shows(container, `Chat reply ${i + 1}.`);
      }
      await say(container, "I love this store");
      await shows(container, "Praise reaction.");
      await shows(container, "Closing line.");
      await waitFor(() => expect(container.querySelector("input.text-input")).toBeNull(), { timeout: 10000 });
      expect(lines().slice(-2)).toEqual(["Praise reaction.", "Closing line."]);
      expect(container.textContent).toContain("I want to buy something");
    } finally {
      unmount();
    }
  });
});

describe("conversation goals — the feature tour's room shape (mounted)", () => {
  it("note, self-opening talk, once-per-visit scenes that add to the notes, recap after the cut", { timeout: 60000 }, async () => {
    activeInk = CASE_INK;
    const { container, unmount } = mount();
    try {
      // The narrator's note is its own tap; nothing is generated for it.
      await shows(container, "NOTE you can ask about the victim or the theory.");
      expect(lines()).toEqual([]);
      await tapUntil(container, () => (container.textContent ?? "").includes("Chat reply 1."), "the opening line");

      // The conversation beat spoke its own opening line, with empty notes.
      await waitFor(() => expect(turnReady(container)).toBe(true), { timeout: 10000 });
      expect(lines()).toEqual(["Chat reply 1."]);
      expect(generations[0].prompt).toContain("TALKBEAT");
      expect(generations[0].prompt).not.toContain("VICTIMFACTS");
      expect(container.textContent).toContain("5 replies left");
      expect(container.textContent).toContain("Enough of the case");

      // A goal: the scene answers, from its own piece of the file. No second
      // opening line when it comes back.
      await say(container, "tell me about the victim");
      await shows(container, "Victim scene.");
      await waitFor(() => expect(turnReady(container)).toBe(true), { timeout: 10000 });
      expect(lines()).toEqual(["Chat reply 1.", "Victim scene."]);
      expect(generations.at(-1)!.prompt).toContain("VICTIMFACTS");
      expect(container.textContent).toContain("4 replies left");
      expect(container.textContent).toContain("Chat reply 1.");

      // The same goal again: the flag sends it straight back, so the line
      // gets the ordinary reply — which now has the victim's facts.
      await say(container, "was the victim alone");
      await shows(container, "Chat reply 2.");
      await waitFor(() => expect(turnReady(container)).toBe(true), { timeout: 10000 });
      expect(lines()).toEqual(["Chat reply 1.", "Victim scene.", "Chat reply 2."]);
      expect(generations.at(-1)!.prompt).toContain("TALKBEAT");
      expect(generations.at(-1)!.prompt).toContain("VICTIMFACTS");
      expect(generations.at(-1)!.prompt).not.toContain("THEORYFACTS");
      expect(container.textContent).toContain("3 replies left");

      // A second scene ADDS to the notes: the next ordinary reply has both.
      await say(container, "what do you think happened");
      await shows(container, "Theory scene.");
      await waitFor(() => expect(turnReady(container)).toBe(true), { timeout: 10000 });
      await say(container, "huh");
      await shows(container, "Chat reply 3.");
      expect(generations.at(-1)!.prompt).toContain("VICTIMFACTS");
      expect(generations.at(-1)!.prompt).toContain("THEORYFACTS");
      await waitFor(() => expect(turnReady(container)).toBe(true), { timeout: 10000 });
      expect(container.textContent).toContain("Last reply");

      // The last allowed line: the cut's line, a tap, then the recap with
      // the count the scenes kept — and the way out.
      await say(container, "thanks");
      await shows(container, "Time up line.");
      await waitFor(() => expect(container.querySelector("input.text-input")).toBeNull(), { timeout: 10000 });
      await tapUntil(container, () => (container.textContent ?? "").includes("RECAP"), "the recap");
      expect(container.textContent).toContain("RECAP you set off 2 of its 2 written scenes.");
      expect(container.textContent).toContain("Back to the wing");
      expect(lines()).toEqual([
        "Chat reply 1.",
        "Victim scene.",
        "Chat reply 2.",
        "Theory scene.",
        "Chat reply 3.",
        "Time up line.",
      ]);
    } finally {
      unmount();
    }
  });
});
