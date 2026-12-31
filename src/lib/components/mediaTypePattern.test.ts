// Mounted proof for `# media_type:` — the type filter reaches the screen
// through the real advance pipeline (StoryPlayer → mediaController), not just
// the controller unit:
//   1. `# media_type: video` + `# media_next` builds a VIDEO-only folder
//      playlist (the story folder also holds a photo and an audio file) and
//      the media layer draws a <video>, never an <img>.
//   2. `# media_type: video` + `# media: <description>` ranks the story's
//      videos by sidecar/filename text (embed_rank) — the image index is never
//      searched — and the matching clip plays.
// The Tauri layer is mocked at invoke/listen, as in storyPlayerSmoke.test.ts.

import { render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

const invokeLog: string[] = [];

const STORY = "/mt";
const M = `${STORY}/media`;

const INK = `
-> playlist

=== playlist ===
# media_type: video
# media_next
The first clip rolls.
+ [Search] -> search

=== search ===
# media_type: video
# media: rain at night
The rain clip plays.
+ [Done] -> END
`;

const SIDECARS: Record<string, string> = {
  [`${M}/rain.mp4`]: "Rain streaking down a window at night.",
  [`${M}/bars.mp4`]: "SMPTE colour bars test pattern.",
};

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    invokeLog.push(cmd);
    switch (cmd) {
      case "get_story":
        return {
          id: "media_type_pattern",
          path: STORY,
          ink_path: `${STORY}/media_type_pattern.ink`,
          ink_content: INK,
          media: [
            // Sorts first: an untyped folder playlist would open on this photo.
            { filename: "alley_rain.jpg", path: `${M}/alley_rain.jpg`, description_path: null, media_type: "Image" },
            { filename: "bars.mp4", path: `${M}/bars.mp4`, description_path: `${M}/bars.txt`, media_type: "Video" },
            { filename: "rain.mp4", path: `${M}/rain.mp4`, description_path: `${M}/rain.txt`, media_type: "Video" },
            { filename: "theme.mp3", path: `${M}/theme.mp3`, description_path: null, media_type: "Audio" },
          ],
          metadata: {
            title: "Media Type Pattern",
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
      case "read_media_descriptions":
        return (args?.paths as string[]).map((p) => ({ path: p, description: SIDECARS[p] ?? null }));
      case "embed_rank": {
        const texts = args?.texts as string[];
        return texts.map((t) => (t.toLowerCase().includes("rain") ? 0.82 : 0.31));
      }
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import StoryPlayer from "./StoryPlayer.svelte";

const findChoice = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button.choice-button")].find((b) =>
    (b.textContent ?? "").includes(label)
  );

async function clickChoice(container: HTMLElement, label: string): Promise<void> {
  for (let i = 0; i < 40 && !findChoice(container, label); i++) {
    container.querySelector<HTMLElement>("[data-story-player]")?.click();
    await new Promise((r) => setTimeout(r, 100));
  }
  const btn = findChoice(container, label);
  expect(btn, `choice "${label}"`).toBeDefined();
  btn!.click();
}

const videoSrc = (container: HTMLElement) =>
  container.querySelector<HTMLVideoElement>(".media-layer video")?.getAttribute("src") ?? null;
const imageShown = (container: HTMLElement) =>
  container.querySelector(".media-layer img.background-image") !== null;

describe("# media_type: video (mounted)", () => {
  it("cycles a video-only playlist and searches videos by text", { timeout: 30000 }, async () => {
    const { container, unmount } = render(StoryPlayer, { storyId: "media_type_pattern", onExit: vi.fn() });
    try {
      await waitFor(() => expect(container.querySelector(".loading")).toBeNull(), { timeout: 5000 });

      // 1. # media_next with # media_type: video → the first VIDEO by filename
      //    (not alley_rain.jpg, which leads the untyped folder playlist).
      await waitFor(() => expect(videoSrc(container)).toBe(`asset://${M}/bars.mp4`), { timeout: 5000 });
      expect(imageShown(container)).toBe(false);

      // 2. A typed semantic search ranks the videos by text, never the image index.
      await clickChoice(container, "Search");
      await waitFor(() => expect(videoSrc(container)).toBe(`asset://${M}/rain.mp4`), { timeout: 5000 });
      expect(imageShown(container)).toBe(false);
      expect(invokeLog).toContain("embed_rank");
      expect(invokeLog).not.toContain("search_media");
    } finally {
      unmount();
    }
  });
});
