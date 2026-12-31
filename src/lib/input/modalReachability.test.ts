// Every popup is controller-usable (AGENTS.md §5):
// mounted with a fake pad, the app's one navigator traps to it,
// the first D-pad press lights a target INSIDE it, and A clicks that target.
//
// A NEW POPUP = ONE ROW in POPUPS below. Rows render the real component with
// minimal props (stores set where a component renders from one). The pad
// runs through the real virtual controller + navigator; layout comes from
// the shared jsdom stub.

import { render, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => (/^list|_list|saves/.test(cmd) ? [] : null)),
  convertFileSrc: (p: string) => `asset://${p}`,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(), revealItemInDir: vi.fn(async () => {}) }));

import { registerPadRoot } from "./padNavigator";
import { topmostModal } from "./controllerInput";
import { stubLayout } from "./testLayout";
import ErrorScreen from "$lib/components/ErrorScreen.svelte";
import CrashStopDialog from "$lib/components/CrashStopDialog.svelte";
import MediaAnalysisDialog from "$lib/components/MediaAnalysisDialog.svelte";
import SaveLoadDialog from "$lib/components/SaveLoadDialog.svelte";
import EngineErrorDialog from "$lib/components/EngineErrorDialog.svelte";
import ModelLoadingDialog from "$lib/components/ModelLoadingDialog.svelte";
import HamburgerMenu from "$lib/components/HamburgerMenu.svelte";
import ResetCharacterDialog from "$lib/launcher/ResetCharacterDialog.svelte";
import NeededModelsDialog from "$lib/components/NeededModelsDialog.svelte";
import LeaveStoryDialog from "$lib/components/LeaveStoryDialog.svelte";
import FirstRunSetup from "$lib/components/FirstRunSetup.svelte";
import AboutDialog from "$lib/components/AboutDialog.svelte";
import FileContextMenu from "$lib/components/FileContextMenu.svelte";
import ClearStoryMemoryDialog from "$lib/components/settings/ClearStoryMemoryDialog.svelte";
import { setupScreenRequest } from "$lib/stores/downloadStore";
import { activeEngineError } from "$lib/stores/engineErrorStore";
import { activeModelLoad } from "$lib/stores/modelLoadStore";

// ── Fake pad through the real virtual controller ─────────────────────────────
const BTN = { A: 0, MENU: 9, DOWN: 13 };
const held = new Set<number>();
const pad = {
  get buttons() {
    return Array.from({ length: 17 }, (_, i) => ({ pressed: held.has(i), value: held.has(i) ? 1 : 0 }));
  },
  axes: [0, 0, 0, 0],
};
const originalGetGamepads = (navigator as Navigator & { getGamepads?: unknown }).getGamepads;

async function press(button: number): Promise<void> {
  held.add(button);
  await new Promise((r) => setTimeout(r, 60));
  held.delete(button);
  await new Promise((r) => setTimeout(r, 60));
}

const noop = () => {};

interface PopupRow {
  name: string;
  mount: () => void;
  /** Some popups open from a button (the ≡ menu opens on MENU). */
  open?: () => Promise<void>;
}

const POPUPS: PopupRow[] = [
  { name: "story error screen", mount: () => render(ErrorScreen, { error: "Broken story", onExit: noop }) },
  {
    name: "crash-stop dialog",
    mount: () => render(CrashStopDialog, { stop: { crumbs: [], unreadable: true }, onSkip: noop, onKeep: noop }),
  },
  {
    name: "media-analysis dialog",
    mount: () =>
      render(MediaAnalysisDialog, {
        progress: { running: true, current: 1, total: 3, currentFile: "a.jpg" },
        onPlayAnyway: noop,
        onWait: noop,
        onAutoAnalyze: noop,
      }),
  },
  {
    name: "save/load dialog",
    mount: () =>
      render(SaveLoadDialog, { storyId: "s", canSave: true, onSave: async () => {}, onLoad: noop, onClose: noop }),
  },
  {
    name: "engine-error dialog",
    mount: () => {
      activeEngineError.set({
        kind: "unknown",
        userMessage: "The model stopped.",
        technicalSummary: "",
        modelName: null,
        context: {},
        suggestedAction: "retry",
        requestId: null,
      } as never);
      render(EngineErrorDialog);
    },
  },
  {
    name: "model-loading dialog",
    mount: () => {
      activeModelLoad.set({ loadId: "1", modelName: "m", phase: "loading", background: false, quiet: false });
      render(ModelLoadingDialog);
    },
  },
  {
    name: "reset-character dialog",
    mount: () =>
      render(ResetCharacterDialog, {
        characterName: "Sarah",
        isLibrary: true,
        onReset: noop,
        onDelete: noop,
        onCancel: noop,
      }),
  },
  {
    name: "needed-models dialog (asked at Play)",
    mount: () =>
      render(NeededModelsDialog, {
        needed: [{ role: "text_embedding", title: "Memory search", model: "BGE-small", note: "", bytes: 1 }],
        onDownload: noop,
        onPlayAnyway: noop,
        onCancel: noop,
      }),
  },
  {
    name: "leave-story dialog",
    mount: () => render(LeaveStoryDialog, { message: "Leave?", onStay: noop, onLeave: noop }),
  },
  {
    name: "clear story memory dialog",
    mount: () =>
      render(ClearStoryMemoryDialog, { titles: ["Demo"], clearing: false, onConfirm: noop, onCancel: noop }),
  },
  { name: "about popup", mount: () => render(AboutDialog, { onClose: noop }) },
  {
    name: "file right-click menu",
    mount: () => render(FileContextMenu, { path: "C:\\stories\\x\\media/a.png", x: 10, y: 10, onClose: noop }),
  },
  {
    name: "first-launch setup",
    mount: () => {
      setupScreenRequest.set(true);
      render(FirstRunSetup);
    },
  },
  {
    name: "≡ menu (opened with MENU)",
    mount: () => render(HamburgerMenu, { onExit: noop, onSaveLoad: noop }),
    open: () => press(BTN.MENU),
  },
];

let unregister: () => void = () => {};

beforeEach(async () => {
  Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [pad] });
  stubLayout();
  unregister = registerPadRoot({ el: () => document.body });
  // Let the controller arm (a press already down on its first frame is
  // treated as held over from before and never fires).
  await new Promise((r) => setTimeout(r, 60));
});

afterEach(() => {
  unregister();
  held.clear();
  activeEngineError.set(null);
  activeModelLoad.set(null);
  vi.restoreAllMocks();
  Object.defineProperty(navigator, "getGamepads", { configurable: true, value: originalGetGamepads });
});

describe("every popup is controller-usable", () => {
  it.each(POPUPS)("$name: the D-pad lights a target inside it and A clicks it", async (row) => {
    row.mount();
    await row.open?.();
    const modal = await waitFor(() => {
      const m = topmostModal(document);
      expect(m, "no aria-modal dialog / role=menu rendered").not.toBeNull();
      return m!;
    });

    await press(BTN.DOWN);
    const lit = await waitFor(() => {
      const el = modal.querySelector<HTMLElement>(".pad-focus");
      expect(el, "the first D-pad press lit nothing inside the popup (controller dead end)").not.toBeNull();
      return el!;
    });

    const clicked = vi.fn();
    lit.addEventListener("click", clicked);
    await press(BTN.A);
    if (lit.matches('select, input[type="range"], input[type="number"]')) {
      expect(lit.classList.contains("pad-adjusting")).toBe(true);
    } else {
      await waitFor(() => expect(clicked).toHaveBeenCalled());
    }
  });
});
