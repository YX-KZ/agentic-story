import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipStatus } from "$lib/bridge";

const bridge = vi.hoisted(() => ({
  status: vi.fn(),
  load: vi.fn(),
  build: vi.fn(),
}));
vi.mock("$lib/bridge", () => ({
  getClipStatus: bridge.status,
  loadClipModel: bridge.load,
  buildMediaIndex: bridge.build,
}));
vi.mock("$lib/stores/transparencyStore", () => ({ addLogEntry: vi.fn() }));

import { ensureClipModelLoaded, initClipSearch } from "./frameworkBootstrap";

const status = (loaded: boolean) => ({ loaded }) as ClipStatus;

beforeEach(() => {
  vi.clearAllMocks();
  bridge.build.mockResolvedValue({
    total_images: 3, folders_indexed: 1, new_images: 0, build_running: false,
  });
});

describe("ensureClipModelLoaded", () => {
  // The launcher starts the load when a story is opened; the story load then
  // asks for it too. The Rust command would load the 1 GB model twice.
  it("shares one load between the launcher and the story load", async () => {
    let finish!: (s: ClipStatus) => void;
    bridge.status.mockResolvedValue(status(false));
    bridge.load.mockReturnValue(new Promise<ClipStatus>((r) => { finish = r; }));

    const fromLauncher = ensureClipModelLoaded();
    const fromStoryLoad = initClipSearch("/stories/x", ["/characters/a"]);
    await vi.waitFor(() => expect(bridge.load).toHaveBeenCalledTimes(1));

    finish(status(true));
    await expect(fromLauncher).resolves.toEqual(status(true));
    await fromStoryLoad;
    expect(bridge.load).toHaveBeenCalledTimes(1);
    expect(bridge.build).toHaveBeenCalledWith("/stories/x", ["/characters/a"]);
  });

  it("does not load a model that is already loaded", async () => {
    bridge.status.mockResolvedValue(status(true));
    await expect(ensureClipModelLoaded()).resolves.toEqual(status(true));
    expect(bridge.load).not.toHaveBeenCalled();
  });

  it("tries again after a failed load instead of remembering the failure", async () => {
    bridge.status.mockResolvedValue(status(false));
    bridge.load.mockRejectedValueOnce(new Error("MODEL_MISSING:clip"));
    await expect(ensureClipModelLoaded()).rejects.toThrow("MODEL_MISSING");

    bridge.load.mockResolvedValueOnce(status(true));
    await expect(ensureClipModelLoaded()).resolves.toEqual(status(true));
    expect(bridge.load).toHaveBeenCalledTimes(2);
  });
});

describe("initClipSearch", () => {
  it("plays without image search when the model is not installed", async () => {
    bridge.status.mockResolvedValue(status(false));
    bridge.load.mockRejectedValue(new Error("MODEL_MISSING:clip"));
    await expect(initClipSearch("/stories/x")).resolves.toBeUndefined();
    expect(bridge.build).not.toHaveBeenCalled();
  });
});
