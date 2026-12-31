// Mounted tests for the phase-4 launcher components. All three are pure
// props/callbacks (no tauri invokes), so they mount directly — the route
// keeps the bridge calls.

import { fireEvent, render } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import ContinueCard from "./ContinueCard.svelte";
import CharacterPickerDialog from "./CharacterPickerDialog.svelte";
import StoryDetail from "./StoryDetail.svelte";
import ResetCharacterDialog from "./ResetCharacterDialog.svelte";
import LauncherTools from "./LauncherTools.svelte";
import { savedPlaceLabel } from "$lib/save/saveTypes";
import type { CharacterIndexEntry, StoryIndexEntry, StoryProgressEntry } from "$lib/bridge";

const story: StoryIndexEntry = {
  id: "the_new_guard",
  title: "The New Guard",
  description: "You're the new guard on a block that eats new guards.",
  path: "/stories/the_new_guard",
  agentic_ink_schema: "1.7",
  schema_compatibility: {
    status: "supported",
    requested: "1.7",
    effective: "1.7",
    minimum_supported: "1.0",
    maximum_supported: "1.7",
    message: "",
    detail: null,
  },
  tags: [],
  compatible_characters: [],
  estimated_minutes: 45,
  content_warnings: [],
  media_count: 0,
};

function char(id: string, name: string, extra: Partial<CharacterIndexEntry> = {}): CharacterIndexEntry {
  return { id, name, path: `/${id}`, tags: [], image_count: 0, ...extra };
}

const progressWithAutosave: StoryProgressEntry = {
  story_id: "the_new_guard",
  times_played: 2,
  times_completed: 0,
  last_played: "2026-09-23T10:00:00Z",
  save_count: 1,
  autosave: {
    slot: "autosave",
    character_ids: ["briggs"],
    created_at: "2026-09-23T10:00:00Z",
    playtime_seconds: 300,
    current_knot: "night_shift",
    model_name: null,
    size_bytes: 100,
    checkpoint_label: null,
  },
};

describe("LauncherTools", () => {
  const base = {
    storyCount: 4,
    characterCount: 3,
    modelCount: 2,
    onModelManager: () => {},
    onMediaTester: () => {},
    onVlmCompare: () => {},
    onAuthoringGuide: () => {},
  };

  it.each([true, false])("offers both authoring tools (development build: %s)", async (isDev) => {
    const onMediaTester = vi.fn();
    const onVlmCompare = vi.fn();
    const { container } = render(LauncherTools, { ...base, isDev, onMediaTester, onVlmCompare });
    const tools = container.querySelector("[data-testid='authoring-tools']")!;
    const [, tester, compare] = Array.from(tools.querySelectorAll("button"));
    expect(tester.textContent).toBe("Media Search Tester");
    expect(compare.textContent).toBe("VLM Comparison");
    await fireEvent.click(tester);
    await fireEvent.click(compare);
    expect(onMediaTester).toHaveBeenCalledOnce();
    expect(onVlmCompare).toHaveBeenCalledOnce();
  });

  it("offers the authoring guide", async () => {
    const onAuthoringGuide = vi.fn();
    const { getByText } = render(LauncherTools, { ...base, isDev: false, onAuthoringGuide });
    await fireEvent.click(getByText("Authoring Guide ↗"));
    expect(onAuthoringGuide).toHaveBeenCalledOnce();
  });

  it("shows System Info in development builds only", () => {
    const dev = render(LauncherTools, { ...base, isDev: true });
    expect(dev.container.querySelector("[data-testid='system-info']")).not.toBeNull();
    dev.unmount();
    const release = render(LauncherTools, { ...base, isDev: false });
    expect(release.container.querySelector("[data-testid='system-info']")).toBeNull();
    expect(release.container.textContent).not.toContain("System Info");
  });
});

describe("savedPlaceLabel", () => {
  it("turns a knot path into words", () => {
    expect(savedPlaceLabel("small_talk.chat")).toBe("small talk, chat");
    expect(savedPlaceLabel("ending")).toBe("ending");
  });
});

describe("ContinueCard", () => {
  it("renders title/cast/time and fires onContinue", async () => {
    const onContinue = vi.fn();
    const { container } = render(ContinueCard, {
      title: "The New Guard",
      castLabel: "Officer Briggs",
      timeLabel: "2h ago",
      onContinue,
    });
    const card = container.querySelector("[data-testid='continue-card']")!;
    expect(card.textContent).toContain("Continue");
    expect(card.textContent).toContain("The New Guard");
    expect(card.textContent).toContain("Officer Briggs");
    expect(card.textContent).toContain("2h ago");
    await fireEvent.click(card);
    expect(onContinue).toHaveBeenCalledOnce();
  });
});

describe("CharacterPickerDialog", () => {
  const sections = [
    {
      label: "Story",
      rows: [
        { id: null, name: "Story default: Briggs", kind: "default" as const },
        { id: "control", name: "Control", kind: "story" as const, badge: "Story cast" },
      ],
    },
    {
      label: "My Characters",
      rows: [{ id: "sarah", name: "Sarah", kind: "library" as const }],
    },
  ];

  it("renders sections and picks a row", async () => {
    const onPick = vi.fn();
    const { container, getByText } = render(CharacterPickerDialog, {
      title: "Choose: guard",
      sections,
      onPick,
      onCancel: vi.fn(),
    });
    expect(container.textContent).toContain("Story");
    expect(container.textContent).toContain("My Characters");
    expect(container.textContent).toContain("Story cast");
    await fireEvent.click(getByText("Sarah"));
    expect(onPick).toHaveBeenCalledWith("sarah");
  });

  it("picking the default row reports null; Escape and scrim cancel", async () => {
    const onPick = vi.fn();
    const onCancel = vi.fn();
    const { container, getByText } = render(CharacterPickerDialog, {
      title: "t",
      sections,
      onPick,
      onCancel,
    });
    await fireEvent.click(getByText("Story default: Briggs"));
    expect(onPick).toHaveBeenCalledWith(null);

    await fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    await fireEvent.click(container.querySelector(".picker-scrim")!);
    expect(onCancel).toHaveBeenCalledTimes(2);
  });
});

describe("StoryDetail", () => {
  const baseProps = {
    story,
    slots: [
      { name: "guard", default: "briggs" },
      { name: "control", default: "control" },
    ],
    storyCast: [char("briggs", "Officer Briggs"), char("control", "Control")],
    library: [char("sarah", "Sarah")],
    slotSelections: {} as Record<string, string>,
    canPlay: true,
    onPlay: vi.fn(),
    onBack: vi.fn(),
    onSlotPick: vi.fn(),
    onSinglePick: vi.fn(),
    toDisplayUrl: (p: string) => `asset://${p}`,
  };

  it("cast is open by default: rows render with no toggle or warning", () => {
    const { container } = render(StoryDetail, { ...baseProps });
    expect(container.textContent).toContain("Officer Briggs (story default)");
    expect(container.textContent).toContain("Your cast");
    expect(container.textContent).not.toContain("Recommended cast");
    expect(container.textContent).not.toContain("Customize characters");
    expect(container.querySelector("[data-testid='spoiler-warning']")).toBeNull();
  });

  it("cast: story slots group under Recommended cast, the rest under Your cast", () => {
    const { container } = render(StoryDetail, {
      ...baseProps,
      slots: [
        { name: "guard", default: "briggs", cast: "story" as const },
        { name: "control", default: "control" },
      ],
    });
    const text = container.textContent ?? "";
    expect(text).toContain("Recommended cast");
    expect(text).toContain("Your cast");
    expect(text.indexOf("Officer Briggs")).toBeLessThan(text.indexOf("Your cast"));
    expect(text.indexOf("Control (story default)")).toBeGreaterThan(text.indexOf("Your cast"));
  });

  it("_secret_cast gates the whole cast: hidden until warned, then revealed", async () => {
    const { container, getByText } = render(StoryDetail, {
      ...baseProps,
      story: { ...story, secret_cast: true },
    });
    // Collapsed: no slot rows, no warning.
    expect(container.textContent).not.toContain("Officer Briggs");
    expect(container.querySelector("[data-testid='spoiler-warning']")).toBeNull();

    await fireEvent.click(getByText("Customize characters ▾"));
    // Warned: warning visible, cast STILL hidden.
    expect(container.querySelector("[data-testid='spoiler-warning']")).not.toBeNull();
    expect(container.textContent).not.toContain("Officer Briggs");

    await fireEvent.click(getByText("Show characters"));
    expect(container.textContent).toContain("Officer Briggs (story default)");
    expect(container.textContent).toContain("guard");
  });

  it("secret: true hides only that slot; keeping the surprise collapses it again", async () => {
    const { container, getByText } = render(StoryDetail, {
      ...baseProps,
      slots: [
        { name: "guard", default: "briggs", secret: true },
        { name: "control", default: "control" },
      ],
    });
    expect(container.textContent).toContain("Control (story default)");
    expect(container.textContent).not.toContain("Officer Briggs");

    await fireEvent.click(getByText("Secret characters ▾"));
    await fireEvent.click(getByText("Keep the surprise"));
    expect(container.querySelector("[data-testid='spoiler-warning']")).toBeNull();
    expect(container.textContent).not.toContain("Officer Briggs");

    await fireEvent.click(getByText("Secret characters ▾"));
    await fireEvent.click(getByText("Show characters"));
    expect(container.textContent).toContain("Officer Briggs (story default)");
  });

  it("picker sorts characters that meet the slot's requires first and badges misfits", async () => {
    const caps = (max_stages: number, outfit_count = 1) => ({
      outfit_count,
      has_default_outfit: false,
      max_stages,
      transitions_declared: false,
      transitions_with_images: false,
      ladders: [],
    });
    const { container, getByText } = render(StoryDetail, {
      ...baseProps,
      slots: [
        { name: "guard", default: "briggs", requires: ["outfit" as const, "staged_outfit" as const] },
        { name: "control", default: "control" },
      ],
      library: [
        char("aaron", "Aaron", { capabilities: caps(0, 0) }),
        char("zoe", "Zoe", { capabilities: caps(3) }),
      ],
    });
    // The role's requirement sits OUTSIDE the row (it is the role's ask, not
    // the character's lack); Briggs (no capability data) misses it, and that
    // shortfall is the warning INSIDE the row.
    const needs = container.querySelector(".cast-slot-needs");
    expect(needs?.textContent).toBe("This role needs a staged outfit");
    expect(needs?.closest(".cast-row")).toBeNull();
    expect(container.querySelector(".cast-row")?.textContent).toContain("⚠ Missing: staged outfit");

    await fireEvent.click(getByText("Officer Briggs (story default)"));
    const names = [...container.querySelectorAll(".picker-row-name")].map((n) => (n.textContent ?? "").trim());
    const mine = names.filter((n) => n.startsWith("Aaron") || n.startsWith("Zoe"));
    expect(mine[0]).toBe("Zoe");
    expect(mine[1]).toContain("Missing: staged outfit");
    expect(container.querySelector(".picker-subtitle")?.textContent).toBe("Needs a staged outfit");
  });

  it("a slot with its own personality casts the story-owned character generated from it", async () => {
    // The block's `guide:` has no default: — the app generated
    // stories/{story}/characters/guide/ from it, and the cast listing now
    // carries it like any writer-shipped folder.
    const { container, getByText } = render(StoryDetail, {
      ...baseProps,
      slots: [
        { name: "guide", description: "A cheerful museum guide." },
        { name: "control", default: "control" },
      ],
      storyCast: [char("guide", "Marnie"), char("control", "Control")],
    });
    expect(container.textContent).toContain("Marnie (story default)");
    expect(container.textContent).not.toContain("inline");

    await fireEvent.click(getByText("Marnie (story default)"));
    // The picker's Story section lists it as a real cast row (right-click
    // target for "Add to My Characters"), not just the default row.
    const names = [...container.querySelectorAll(".picker-row-name")].map((n) => (n.textContent ?? "").trim());
    expect(names.some((n) => n.startsWith("Story default: Marnie"))).toBe(true);
    expect(names.some((n) => n.startsWith("Marnie") && n.includes("Story cast"))).toBe(true);
  });

  it("a default: the player doesn't have shows the slot's own stand-in, never the missing id", async () => {
    // The trainer's default is another story's cast member. Until the player
    // adds him, the slot plays the character generated from the block — and
    // the row names that one.
    const trainer = {
      name: "trainer",
      displayName: "Workout Trainer",
      description: "A fitness coach.",
      default: "reyes_mendez_coach",
    };
    const props = { ...baseProps, slots: [trainer, { name: "control", default: "control" }] };

    // Not written yet (it is generated on first play): the block's name: names it.
    const fresh = render(StoryDetail, { ...props, storyCast: [char("control", "Control")] });
    expect(fresh.container.textContent).toContain("Workout Trainer (story default)");
    expect(fresh.container.textContent).not.toContain("reyes_mendez_coach");
    fresh.unmount();

    // On disk: its own name and thumbnail, and the picker's default row agrees.
    const standIn = char("trainer", "Workout Trainer", { thumbnail: "/s/trainer/thumbnail.png" });
    const played = render(StoryDetail, { ...props, storyCast: [standIn, char("control", "Control")] });
    expect(played.container.querySelector(".cast-thumb")?.getAttribute("src")).toBe("asset:///s/trainer/thumbnail.png");
    await fireEvent.click(played.getByText("Workout Trainer (story default)"));
    const names = [...played.container.querySelectorAll(".picker-row-name")].map((n) => (n.textContent ?? "").trim());
    expect(names.some((n) => n.startsWith("Story default: Workout Trainer"))).toBe(true);
    played.unmount();

    // Once the real default is in the library, it is the default again.
    const added = render(StoryDetail, {
      ...props,
      storyCast: [standIn, char("control", "Control")],
      library: [char("reyes_mendez_coach", "Reyes Mendez")],
    });
    expect(added.container.textContent).toContain("Reyes Mendez (story default)");
    expect(added.container.textContent).not.toContain("Workout Trainer (story default)");
  });

  it("right-clicking a slot row opens the lifecycle menu for the character cast in it", async () => {
    const onRowContext = vi.fn();
    const { getByText } = render(StoryDetail, { ...baseProps, onRowContext });
    await fireEvent.contextMenu(getByText("Officer Briggs (story default)"));
    expect(onRowContext).toHaveBeenCalledTimes(1);
    const row = onRowContext.mock.calls[0][1];
    expect(row).toMatchObject({ id: "briggs", name: "Officer Briggs", kind: "story" });
  });

  it("a library copy shadows the story's cast member of the same id", () => {
    // Promotion put `control` in My Characters: the row shows the player's
    // copy (library wins, same order as the runtime resolver).
    const { container } = render(StoryDetail, {
      ...baseProps,
      library: [char("sarah", "Sarah"), char("control", "My Control")],
    });
    expect(container.textContent).toContain("My Control (story default)");
    expect(container.textContent).not.toMatch(/(?<!My )Control \(story default\)/);
  });

  it("slot row opens the picker; picking routes through onSlotPick", async () => {
    const onSlotPick = vi.fn();
    const { container, getByText } = render(StoryDetail, { ...baseProps, onSlotPick });
    await fireEvent.click(getByText("Officer Briggs (story default)"));
    // Picker open with sections; pick the library character.
    expect(container.textContent).toContain("My Characters");
    await fireEvent.click(getByText("Sarah"));
    expect(onSlotPick).toHaveBeenCalledWith("guard", "sarah");
  });

  it("with any saves: Continue + New Game; without: one Play button", async () => {
    const onContinue = vi.fn();
    const onPlay = vi.fn();
    const withSave = render(StoryDetail, {
      ...baseProps,
      progress: progressWithAutosave,
      onContinue,
      onPlay,
    });
    expect(withSave.container.textContent).toContain("Continue");
    expect(withSave.container.textContent).toContain("New Game");
    // The two buttons are DIFFERENT actions: Continue asks about saves,
    // New Game starts fresh — each fires its own callback.
    await fireEvent.click(withSave.getByText("Continue"));
    expect(onContinue).toHaveBeenCalledOnce();
    expect(onPlay).not.toHaveBeenCalled();
    await fireEvent.click(withSave.getByText("New Game"));
    expect(onPlay).toHaveBeenCalledOnce();
    withSave.unmount();

    // Checkpoints/manual saves but NO autosave (a finished story): Continue
    // still appears, so chapter select stays reachable.
    const chaptersOnly = render(StoryDetail, {
      ...baseProps,
      progress: { ...progressWithAutosave, autosave: null, save_count: 2 },
      onContinue: vi.fn(),
    });
    expect(chaptersOnly.container.textContent).toContain("Continue");
    chaptersOnly.unmount();

    const fresh = render(StoryDetail, { ...baseProps });
    expect(fresh.container.textContent).toContain("Play Story");
    expect(fresh.container.textContent).not.toContain("New Game");
  });
});

describe("ResetCharacterDialog", () => {
  const base = {
    characterName: "Sarah",
    isLibrary: true,
    onReset: vi.fn(),
    onDelete: vi.fn(),
    onCancel: vi.fn(),
  };

  it("reset is gated behind typing 'delete' and reports exactly the checked classes", async () => {
    const onReset = vi.fn();
    const { container } = render(ResetCharacterDialog, { ...base, onReset });
    const button = container.querySelector<HTMLButtonElement>("[data-testid='reset-button']")!;
    const input = container.querySelector<HTMLInputElement>("[data-testid='delete-confirm-input']")!;

    // A stray click must not erase a character's memory: disabled until typed.
    // (fireEvent bypasses `disabled`, so the gate is the attribute itself —
    // a real pointer can't fire a disabled button.)
    expect(button.disabled).toBe(true);
    await fireEvent.input(input, { target: { value: "del" } });
    expect(button.disabled).toBe(true);
    await fireEvent.input(input, { target: { value: "delete" } });
    expect(button.disabled).toBe(false);

    // Defaults: memories checked, stats not.
    await fireEvent.click(button);
    expect(onReset).toHaveBeenCalledWith(true, false);

    // Check stats too.
    const boxes = container.querySelectorAll<HTMLInputElement>(".reset-option input");
    await fireEvent.click(boxes[1]);
    await fireEvent.click(button);
    expect(onReset).toHaveBeenLastCalledWith(true, true);

    // Nothing checked → nothing to erase, even when armed.
    await fireEvent.click(boxes[0]);
    await fireEvent.click(boxes[1]);
    expect(button.disabled).toBe(true);
  });

  it("delete is gated behind the same typed 'delete' (case-insensitive)", async () => {
    const onDelete = vi.fn();
    const { container } = render(ResetCharacterDialog, { ...base, onDelete });
    const button = container.querySelector<HTMLButtonElement>("[data-testid='delete-button']")!;
    const input = container.querySelector<HTMLInputElement>("[data-testid='delete-confirm-input']")!;

    expect(button.disabled).toBe(true);

    await fireEvent.input(input, { target: { value: "del" } });
    expect(button.disabled).toBe(true);

    await fireEvent.input(input, { target: { value: "DELETE" } });
    expect(button.disabled).toBe(false);
    await fireEvent.click(button);
    expect(onDelete).toHaveBeenCalledOnce();
  });

  it("story-owned characters get no delete section at all", () => {
    const { container } = render(ResetCharacterDialog, { ...base, isLibrary: false });
    expect(container.querySelector("[data-testid='delete-button']")).toBeNull();
    expect(container.textContent).not.toContain("Delete character");
  });
});
