// About: the releases link has to reach the player's browser.

import { fireEvent, render, screen } from "@testing-library/svelte";
import { beforeEach, expect, it, vi } from "vitest";

const openUrl = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), convertFileSrc: (p: string) => p }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));

import AboutDialog from "./AboutDialog.svelte";

beforeEach(() => {
  openUrl.mockReset();
});

it("opens the llama.cpp releases page in the browser and stays open", async () => {
  const onClose = vi.fn();
  render(AboutDialog, { onClose });
  await fireEvent.click(screen.getByRole("button", { name: "llama.cpp releases page" }));
  expect(openUrl).toHaveBeenCalledWith("https://github.com/ggerganov/llama.cpp/releases");
  expect(onClose).not.toHaveBeenCalled();
});

it("says so when the browser can't be opened", async () => {
  openUrl.mockRejectedValue("no browser");
  render(AboutDialog, { onClose: () => {} });
  await fireEvent.click(screen.getByRole("button", { name: "llama.cpp releases page" }));
  expect((await screen.findByRole("alert")).textContent).toContain("no browser");
});
