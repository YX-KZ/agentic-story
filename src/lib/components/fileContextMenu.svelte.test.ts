// The file right-click menu closes first, then acts. Its caller renders it
// from one piece of state (`{#if menu}<FileContextMenu path={menu.path} …`),
// so closing sets that state to null and the `path` prop can no longer be
// read. These tests mount it the same way: `menu` is reactive state (hence
// the `.svelte.test.ts` name) and `path` a live view of it that throws once
// closed.

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revealItemInDir = vi.fn(async (_path: string) => {});
vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: (path: string) => revealItemInDir(path) }));

import FileContextMenu from "./FileContextMenu.svelte";

const MIXED = "C:\\stories\\x\\media/a.png";
const NATIVE = "C:\\stories\\x\\media\\a.png";

let menu = $state<{ path: string } | null>(null);
let notices: string[];
let app: Record<string, unknown> | null = null;
const writeText = vi.fn(async (_text: string) => {});

function open(): void {
  menu = { path: MIXED };
  notices = [];
  app = mount(FileContextMenu, {
    target: document.body,
    props: {
      // What the caller's `path={menu.path}` compiles to: read on demand.
      get path() {
        return menu!.path;
      },
      x: 10,
      y: 10,
      // What `{#if menu}` does when the state clears: the menu is still
      // there for the rest of the click handler, and gone before anything
      // re-renders (the removal is queued ahead of Svelte's own update).
      onClose: () => {
        const closing = app;
        app = null;
        queueMicrotask(() => closing && unmount(closing));
        menu = null;
      },
      onNotice: (text: string) => {
        notices.push(text);
      },
    },
  });
  flushSync();
}

function item(label: RegExp): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) =>
    label.test(b.textContent ?? ""),
  );
  expect(found, `no menu item matching ${label}`).toBeTruthy();
  return found!;
}

beforeEach(() => {
  revealItemInDir.mockClear();
  writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});

afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = "";
});

describe("file right-click menu", () => {
  it("copies the real path after closing", async () => {
    open();
    item(/^Copy file path$/).click();
    await vi.waitFor(() => expect(notices).toEqual([`Copied: ${NATIVE}`]));
    expect(writeText).toHaveBeenCalledWith(NATIVE);
    expect(menu).toBeNull();
  });

  it("shows the file after closing", async () => {
    open();
    item(/^Show in /).click();
    await vi.waitFor(() => expect(revealItemInDir).toHaveBeenCalledWith(MIXED));
    expect(notices).toEqual([]);
    expect(menu).toBeNull();
  });

  it("says why when the file can't be shown", async () => {
    revealItemInDir.mockRejectedValueOnce(new Error("gone"));
    open();
    item(/^Show in /).click();
    await vi.waitFor(() => expect(notices).toEqual([`Could not show ${NATIVE}: Error: gone`]));
  });

  it("says why when the path can't be copied", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    open();
    item(/^Copy file path$/).click();
    await vi.waitFor(() => expect(notices).toEqual(["Could not copy the path: Error: denied"]));
  });
});
