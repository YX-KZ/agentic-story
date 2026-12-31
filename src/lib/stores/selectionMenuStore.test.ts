import { beforeEach, describe, expect, it } from "vitest";
import { get } from "svelte/store";
import {
  pendingSelectionMenu,
  requestSelectionMenu,
  resetSelectionMenuStore,
  resolveSelectionMenu,
} from "./selectionMenuStore";

const OPTIONS = [
  { id: "workout", label: "Workout" },
  { id: "formal", label: "Formal" },
];

beforeEach(() => resetSelectionMenuStore());

describe("selectionMenuStore — single-slot promise bridge", () => {
  it("sets the pending request and resolves with the confirmed id", async () => {
    const p = requestSelectionMenu("Choose", OPTIONS, "formal");
    const pending = get(pendingSelectionMenu);
    expect(pending?.title).toBe("Choose");
    expect(pending?.options).toHaveLength(2);
    expect(pending?.initialId).toBe("formal");

    resolveSelectionMenu("workout");
    await expect(p).resolves.toBe("workout");
    expect(get(pendingSelectionMenu)).toBeNull();
  });

  it("reset resolves a parked promise with null (never abandons it)", async () => {
    const p = requestSelectionMenu("Choose", OPTIONS);
    resetSelectionMenuStore();
    await expect(p).resolves.toBeNull();
    expect(get(pendingSelectionMenu)).toBeNull();
  });

  it("rejects a second concurrent menu instead of clobbering the first", async () => {
    const first = requestSelectionMenu("One", OPTIONS);
    await expect(requestSelectionMenu("Two", OPTIONS)).rejects.toThrow(/already open/);
    // The first request is untouched.
    resolveSelectionMenu("formal");
    await expect(first).resolves.toBe("formal");
  });

  it("rejects an empty option list", async () => {
    await expect(requestSelectionMenu("Empty", [])).rejects.toThrow(/at least one/);
    expect(get(pendingSelectionMenu)).toBeNull();
  });

  it("reset with nothing pending is a no-op", () => {
    expect(() => resetSelectionMenuStore()).not.toThrow();
  });
});
