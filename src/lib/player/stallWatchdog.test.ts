import { get } from "svelte/store";
import { beforeEach, describe, expect, it } from "vitest";
import { beginInFlight, listInFlight, resetInFlightForTests, trackInFlight } from "$lib/inFlight";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import { createStallWatchdog } from "./stallWatchdog";

function watchdogEntries() {
  return get(transparencyLogs).filter((e) => e.source === "stall_watchdog");
}

describe("in-flight registry", () => {
  beforeEach(() => resetInFlightForTests());

  it("tracks a promise until it settles, either way", async () => {
    let resolve!: () => void;
    const ok = trackInFlight("invoke", "search_memories", new Promise<void>((r) => { resolve = r; }));
    const bad = trackInFlight("player", "image pick", Promise.reject(new Error("x")));
    expect(listInFlight().map((o) => o.label)).toEqual(["search_memories", "image pick"]);
    await expect(bad).rejects.toThrow("x");
    resolve();
    await ok;
    expect(listInFlight()).toEqual([]);
  });

  it("ending twice is harmless", () => {
    const end = beginInFlight("llm_stream", "reply stream (slot 3)");
    end();
    end();
    expect(listInFlight()).toEqual([]);
  });
});

describe("stall watchdog", () => {
  let t = 0;
  let label: string | null = null;
  let streaming = false;

  beforeEach(() => {
    resetInFlightForTests();
    transparencyLogs.set([]);
    t = 0;
    label = null;
    streaming = false;
  });

  const make = () =>
    createStallWatchdog({
      waitingLabel: () => label,
      snapshot: () => ({ flowState: "GENERATING" }),
      replyStreaming: () => streaming,
      now: () => t,
    });

  function runFor(wd: ReturnType<typeof make>, ms: number) {
    for (let i = 0; i < ms / 1000; i++) {
      t += 1000;
      wd.tick();
    }
  }

  it("stays quiet while a reply streams, or when the stall is short", () => {
    const wd = make();
    label = "Host is thinking";
    streaming = true;
    runFor(wd, 120_000);
    streaming = false;
    runFor(wd, 15_000);
    expect(watchdogEntries()).toEqual([]);
  });

  it("names what is pending at 20 s and 60 s, then reports the clear", () => {
    const wd = make();
    const endSearch = beginInFlight("invoke", "search_memories");
    label = "Host is thinking";
    runFor(wd, 21_000);
    let entries = watchdogEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0].severity).toBe("warning");
    expect(entries[0].message).toMatch(/^Stalled: "Host is thinking" for 20s with no reply streaming — waiting on: backend search_memories/);
    expect(entries[0].details?.state).toEqual({ flowState: "GENERATING" });

    runFor(wd, 40_000);
    expect(watchdogEntries()).toHaveLength(2);
    runFor(wd, 100_000);
    expect(watchdogEntries()).toHaveLength(2); // next one is at 6 min

    endSearch();
    label = null;
    runFor(wd, 1000);
    entries = watchdogEntries();
    expect(entries).toHaveLength(3);
    expect(entries[2].message).toMatch(/^Stall cleared after \d+s \(indicator gone\)/);
  });

  it("says so when nothing is pending (a stale flag)", () => {
    const wd = make();
    label = "Thinking...";
    runFor(wd, 21_000);
    expect(watchdogEntries()[0].message).toContain("nothing is pending — a state flag was left set");
  });

  it("ignores speculative streams in the pending list", () => {
    const wd = make();
    beginInFlight("llm_speculation", "speculative stream (slot 3)");
    label = "Host is thinking";
    runFor(wd, 21_000);
    expect(watchdogEntries()[0].message).toContain("nothing is pending");
  });
});
