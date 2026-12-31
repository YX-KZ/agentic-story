// Settings: four tabs over one settings object and one Save button.

import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (p: string) => p }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import SettingsPanel from "./SettingsPanel.svelte";
import { registerPadRoot } from "$lib/input/padNavigator";
import { stubLayout } from "$lib/input/testLayout";
import { activeStoryMemory } from "$lib/stores/storyMemoryStore";

const range = { min: 1, max: 2 };

function settingsFile() {
  return {
    llm: { model_path: null, story_override_path: null, context_size: 8192, gpu_layers: -1, max_character_slots: 2, predictive_generation: true, speculative_decoding: "auto" },
    ui: { ui_scale: 1, font_size: 16, input_method: "text", high_contrast: false, reduce_motion: false, text_shadow_enabled: true, text_shadow_softness: 2, text_shadow_distance: 1 },
    timer: {
      pause_on_blur: true,
      ranges: { very_short: range, short: range, medium: range, long: range, very_long: range, marathon: range },
    },
    media_analysis: { auto_analyze: false },
    player: { name: "Robin" },
    last_story: null,
    last_character: null,
  };
}

let saveFails = false;
let storyMemories: { story_id: string; title: string; story_dir: string }[] = [];

beforeEach(() => {
  saveFails = false;
  storyMemories = [];
  activeStoryMemory.set(null);
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args?: { storyDir?: string }) => {
    if (cmd === "list_story_memories") return [...storyMemories];
    if (cmd === "clear_story_memory") {
      if (args?.storyDir === "/s/locked") throw "in use";
      storyMemories = storyMemories.filter((s) => s.story_dir !== args?.storyDir);
      return 1;
    }
    if (cmd === "get_current_settings") return settingsFile();
    if (cmd === "save_settings" && saveFails) throw new Error("disk full");
    if (/^list/.test(cmd)) return [];
    return null;
  });
});

afterEach(() => vi.restoreAllMocks());

const tab = (name: RegExp) => screen.getByRole("tab", { name });
const headings = () => screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
const saveButton = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;

/** The panel remembers its last tab between openings, so start from You. */
async function open() {
  render(SettingsPanel, { onClose: () => {} });
  await screen.findAllByRole("tab");
  await fireEvent.click(tab(/^You/));
}

function savedSettings(): ReturnType<typeof settingsFile> {
  const call = invoke.mock.calls.find(([cmd]) => cmd === "save_settings");
  expect(call, "save_settings was never called").toBeTruthy();
  return call![1].settings;
}

describe("Settings tabs", () => {
  it.each([
    [/^You/, ["Your Stable Identity", "Timers", "Timer Appearance"]],
    [/^Display/, ["Display", "Text"]],
    [/^Input/, ["Input", "Word Wheel", "Keyboard", "Controller"]],
    [/^Data/, ["Content", "Documentation", "Logs", "AI Models", "Images & Memory"]],
  ])("%s shows its own cards", async (name, cards) => {
    await open();
    await fireEvent.click(tab(name));
    expect(tab(name).getAttribute("aria-selected")).toBe("true");
    expect(headings()).toEqual(cards);
  });

  it("an edit survives a tab switch and is saved from another tab", async () => {
    await open();
    await fireEvent.input(screen.getByLabelText("Name"), { target: { value: "Ash" } });
    await fireEvent.click(tab(/^Display/));
    await fireEvent.click(tab(/^You/));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Ash");

    await fireEvent.click(tab(/^Data/));
    await fireEvent.click(saveButton());
    await waitFor(() => expect(savedSettings().player.name).toBe("Ash"));
  });

  it("a bad timer range turns Save off and marks You from every tab", async () => {
    await open();
    expect(screen.queryByLabelText("needs fixing")).toBeNull();
    await fireEvent.input(screen.getByLabelText("Short minimum seconds"), { target: { value: "9" } });
    await fireEvent.click(tab(/^Input/));
    expect(saveButton().disabled).toBe(true);
    expect(saveButton().title).toContain("You → Timers");
    expect(tab(/^You/).contains(screen.getByLabelText("needs fixing"))).toBe(true);
  });

  it("a failed save shows the error and keeps the form and its edits", async () => {
    await open();
    saveFails = true;
    await fireEvent.input(screen.getByLabelText("Name"), { target: { value: "Ash" } });
    await fireEvent.click(saveButton());
    expect((await screen.findByRole("alert")).textContent).toContain("disk full");
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Ash");
  });

  it("Left and Right switch tabs, move the focus, and wrap around", async () => {
    await open();
    await fireEvent.keyDown(tab(/^You/), { key: "ArrowRight" });
    expect(document.activeElement).toBe(tab(/^Display/));
    expect(headings()).toContain("Text");
    await fireEvent.keyDown(tab(/^Display/), { key: "ArrowLeft" });
    await fireEvent.keyDown(tab(/^You/), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(tab(/^Data/));
  });

  it("opens on the tab used last", async () => {
    await open();
    await fireEvent.click(tab(/^Input/));
    document.body.replaceChildren();
    render(SettingsPanel, { onClose: () => {} });
    await screen.findAllByRole("tab");
    expect(tab(/^Input/).getAttribute("aria-selected")).toBe("true");
  });

  it("the controller reaches every tab and A opens one", async () => {
    const held = new Set<number>();
    const pad = {
      get buttons() {
        return Array.from({ length: 17 }, (_, i) => ({ pressed: held.has(i), value: held.has(i) ? 1 : 0 }));
      },
      axes: [0, 0, 0, 0],
    };
    const original = navigator.getGamepads;
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [pad] });
    stubLayout();
    const unregister = registerPadRoot({ el: () => document.body });
    const press = async (button: number) => {
      await new Promise((r) => setTimeout(r, 60));
      held.add(button);
      await new Promise((r) => setTimeout(r, 60));
      held.delete(button);
    };
    try {
      await open();
      for (let i = 0; i < 12 && !tab(/^Display/).classList.contains("pad-focus"); i++) await press(13);
      expect(tab(/^Display/).classList.contains("pad-focus")).toBe(true);
      await press(0);
      await waitFor(() => expect(headings()).toEqual(["Display", "Text"]));
    } finally {
      unregister();
      Object.defineProperty(navigator, "getGamepads", { configurable: true, value: original });
    }
  });
});

describe("Clear Story Memory", () => {
  const story = (id: string, title: string) => ({ story_id: id, title, story_dir: `/s/${id}` });
  const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
  const type = (value: string) => fireEvent.input(screen.getByPlaceholderText("delete"), { target: { value } });
  const cleared = () =>
    invoke.mock.calls.filter(([cmd]) => cmd === "clear_story_memory").map(([, args]) => args.storyDir);

  async function openData() {
    await open();
    await fireEvent.click(tab(/^Data/));
  }

  it("says so when no story has data", async () => {
    await openData();
    expect(await screen.findByText("No data for stories yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear All Stories…" })).toBeNull();
  });

  it("clears one story, with none running, only after 'delete' is typed", async () => {
    storyMemories = [story("coach", "Workout"), story("show", "Showcase")];
    await openData();
    await screen.findByText("Workout");
    await fireEvent.click(button("Clear Workout"));
    expect(button("OK, erase").disabled).toBe(true);
    await type("delet");
    expect(button("OK, erase").disabled).toBe(true);
    await type("delete");
    expect(cleared()).toEqual([]);
    await fireEvent.click(button("OK, erase"));
    await waitFor(() => expect(screen.queryByText("Workout")).toBeNull());
    expect(cleared()).toEqual(["/s/coach"]);
    expect(screen.getByText("Showcase")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Escape closes only the confirmation and clears nothing", async () => {
    storyMemories = [story("coach", "Workout")];
    await openData();
    await screen.findByText("Workout");
    await fireEvent.click(button("Clear Workout"));
    const under = vi.fn();
    window.addEventListener("keydown", under);
    await fireEvent.keyDown(screen.getByPlaceholderText("delete"), { key: "Escape" });
    window.removeEventListener("keydown", under);
    expect(under).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(cleared()).toEqual([]);
  });

  it("Clear All goes through the running story's own handle and past a failure", async () => {
    storyMemories = [story("live", "Live"), story("locked", "Locked"), story("show", "Showcase")];
    const clear = vi.fn(async () => {
      storyMemories = storyMemories.filter((s) => s.story_id !== "live");
      return 1;
    });
    activeStoryMemory.set({ storyId: "live", clear });
    await openData();
    await screen.findByText("Live");
    await fireEvent.click(button("Clear All Stories…"));
    await type("delete");
    await fireEvent.click(button("OK, erase"));
    expect((await screen.findByRole("alert")).textContent).toContain("Locked: in use");
    expect(screen.getByRole("status").textContent).toBe("Cleared Live, Showcase.");
    expect(clear).toHaveBeenCalledOnce();
    expect(cleared()).toEqual(["/s/locked", "/s/show"]);
  });
});
