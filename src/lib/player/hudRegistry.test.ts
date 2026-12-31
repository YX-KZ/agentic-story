import { describe, it, expect, vi, beforeEach } from "vitest";
import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import {
  cooldownFill,
  createHudRegistry,
  formatCooldownMessage,
  formatCooldownTime,
  hudAvailability,
  parseHudCooldownValue,
  parseHudIdList,
  restoreHudActions,
  snapshotHudActions,
  type HudAction,
} from "./hudRegistry";
import type { SoundPlayer } from "$lib/sound";

function makeRegistry(opts: { storyPath?: string; soundPlayer?: SoundPlayer | null } = {}) {
  const hudActions: HudAction[] = [];
  const executed: string[] = [];
  const rejected: Array<{ id: string; message: string; reason: string; source: string }> = [];
  const state = { inFlight: false };
  const registry = createHudRegistry({
    getHudActions: () => hudActions,
    getSoundPlayer: () => opts.soundPlayer ?? null,
    getStoryPath: () => opts.storyPath,
    isInFlight: () => state.inFlight,
    execute: async (id) => {
      executed.push(id);
    },
    onRejected: (id, message, reason, source) => rejected.push({ id, message, reason, source }),
  });
  return { hudActions, executed, rejected, state, ...registry };
}

beforeEach(() => {
  transparencyLogs.set([]);
});

describe("processHudActionTag", () => {
  it("registers a sandboxed action and logs it", () => {
    const { hudActions, processHudActionTag } = makeRegistry();
    processHudActionTag("fire, Fire Weapons, fire_action");

    expect(hudActions).toEqual([
      {
        id: "fire",
        label: "Fire Weapons",
        targetKnot: "fire_action",
        direct: false,
        enabled: true,
        usesRemaining: null,
        usesMax: null,
        cooldownSec: null,
        cooldownMessage: null,
        cooldownRemainingMs: 0,
      },
    ]);
    const logs = get(transparencyLogs).filter((e) => e.category === "hud");
    expect(logs[0].message).toContain("Fire Weapons (fire) → fire_action");
  });

  it("updates an existing action in place (direct form re-enables it)", () => {
    const { hudActions, processHudActionTag, setHudActionEnabled } = makeRegistry();
    processHudActionTag("fire, Fire Weapons, fire_action");
    setHudActionEnabled("fire", false);

    processHudActionTag("fire, Fire Torpedoes, -> torpedo_bay");

    expect(hudActions).toHaveLength(1);
    expect(hudActions[0]).toMatchObject({
      label: "Fire Torpedoes",
      targetKnot: "torpedo_bay",
      direct: true,
      enabled: true,
    });
  });

  it("ignores a malformed value", () => {
    const { hudActions, processHudActionTag } = makeRegistry();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    processHudActionTag("just_an_id");
    expect(hudActions).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("setHudActionEnabled / processHudUsesTag", () => {
  it("toggles a known action and warns on an unknown id", () => {
    const { hudActions, processHudActionTag, setHudActionEnabled } = makeRegistry();
    processHudActionTag("scan, Scan, scan_action");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    setHudActionEnabled("scan", false);
    expect(hudActions[0].enabled).toBe(false);

    setHudActionEnabled("ghost", true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ghost"));
    warn.mockRestore();
  });

  it("sets the per-scene use limit and rejects bad counts", () => {
    const { hudActions, processHudActionTag, processHudUsesTag } = makeRegistry();
    processHudActionTag("scan, Scan, scan_action");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    processHudUsesTag("scan, 3");
    expect(hudActions[0]).toMatchObject({ usesMax: 3, usesRemaining: 3 });

    processHudUsesTag("scan, minus-two");
    processHudUsesTag("scan");
    expect(hudActions[0]).toMatchObject({ usesMax: 3, usesRemaining: 3 });
    warn.mockRestore();
  });
});

describe("parsers (1.17)", () => {
  it("parseHudCooldownValue: id, seconds[, message] — message keeps its commas", () => {
    expect(parseHudCooldownValue("flip, 5")).toEqual({ id: "flip", seconds: 5, message: null });
    expect(parseHudCooldownValue("flip, 2.5, Cooling, please wait — [time]s")).toEqual({
      id: "flip",
      seconds: 2.5,
      message: "Cooling, please wait — [time]s",
    });
    for (const bad of ["flip", "flip, 0", "flip, -3", "flip, soon", ", 5", "flip, 5s", "flip, "]) {
      expect(parseHudCooldownValue(bad), bad).toBeNull();
    }
  });

  it("parseHudIdList splits and trims, dropping empties", () => {
    expect(parseHudIdList("fire")).toEqual(["fire"]);
    expect(parseHudIdList(" fire , scan,, ")).toEqual(["fire", "scan"]);
  });

  it("formats time to one decimal, rounding up, and substitutes [time]", () => {
    expect(formatCooldownTime(3240)).toBe("3.3");
    expect(formatCooldownTime(40)).toBe("0.1");
    expect(formatCooldownTime(0)).toBe("0.0");
    const base = { cooldownRemainingMs: 3200 };
    expect(formatCooldownMessage({ ...base, cooldownMessage: null })).toBe("available in 3.2 seconds");
    expect(formatCooldownMessage({ ...base, cooldownMessage: "Back in [time]s ([time])" })).toBe("Back in 3.2s (3.2)");
  });
});

describe("hudAvailability — the one gate's verdicts", () => {
  const base: HudAction = {
    id: "flip", label: "Flip", targetKnot: "k", direct: false, enabled: true,
    usesRemaining: null, usesMax: null, cooldownSec: null, cooldownMessage: null, cooldownRemainingMs: 0,
  };
  it("passes a plain button and names each reason otherwise", () => {
    expect(hudAvailability(base, { inFlight: false })).toEqual({ usable: true });
    expect(hudAvailability({ ...base, enabled: false }, { inFlight: false })).toMatchObject({ usable: false, reason: "disabled" });
    expect(hudAvailability({ ...base, usesRemaining: 0 }, { inFlight: false })).toMatchObject({ usable: false, reason: "no-uses" });
    expect(hudAvailability(base, { inFlight: true })).toMatchObject({ usable: false, reason: "busy" });
    expect(hudAvailability({ ...base, cooldownSec: 5, cooldownRemainingMs: 1500 }, { inFlight: false })).toEqual({
      usable: false,
      reason: "cooldown",
      message: "available in 1.5 seconds",
    });
  });
  it("cooldownFill runs 0 → 1 and is full when ready", () => {
    expect(cooldownFill({ cooldownSec: 10, cooldownRemainingMs: 10000 })).toBe(0);
    expect(cooldownFill({ cooldownSec: 10, cooldownRemainingMs: 2500 })).toBe(0.75);
    expect(cooldownFill({ cooldownSec: 10, cooldownRemainingMs: 0 })).toBe(1);
    expect(cooldownFill({ cooldownSec: null, cooldownRemainingMs: 0 })).toBe(1);
  });
});

describe("processHudCooldownTag + the clock", () => {
  function withFlip(seconds = 5, message = "") {
    const r = makeRegistry();
    r.processHudActionTag("flip, Flip a coin, flip_action");
    r.processHudCooldownTag(message ? `flip, ${seconds}, ${message}` : `flip, ${seconds}`);
    return r;
  }

  it("declares the lock without starting it, and warns on bad input", () => {
    const { hudActions, processHudCooldownTag } = withFlip(5, "Cooling — [time]s");
    expect(hudActions[0]).toMatchObject({ cooldownSec: 5, cooldownMessage: "Cooling — [time]s", cooldownRemainingMs: 0 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    processHudCooldownTag("ghost, 5");
    processHudCooldownTag("flip, 0");
    processHudCooldownTag("flip");
    expect(warn).toHaveBeenCalledTimes(3);
    expect(hudActions[0].cooldownSec).toBe(5);
    warn.mockRestore();
  });

  it("a successful press runs the action and starts the lock; a second press is refused", async () => {
    const r = withFlip(5);
    expect(await r.activateHud("flip", "click")).toBe(true);
    expect(r.executed).toEqual(["flip"]);
    expect(r.hudActions[0].cooldownRemainingMs).toBe(5000);

    expect(await r.activateHud("flip", "click")).toBe(false);
    expect(r.executed).toEqual(["flip"]); // spamming did nothing
    expect(r.rejected).toEqual([
      { id: "flip", message: "available in 5.0 seconds", reason: "cooldown", source: "click" },
    ]);
    // A refused press must not restart the lock.
    expect(r.hudActions[0].cooldownRemainingMs).toBe(5000);
  });

  it("every input source goes through the same gate", async () => {
    const r = withFlip(5);
    await r.activateHud("flip", "key");
    for (const source of ["click", "chord", "touch", "pad", "wheel"] as const) {
      await r.activateHud("flip", source);
    }
    expect(r.executed).toEqual(["flip"]);
    expect(r.rejected.map((x) => x.source)).toEqual(["click", "chord", "touch", "pad", "wheel"]);
  });

  it("ticks down, uses the author's message, and unlocks at zero", async () => {
    const r = withFlip(5, "Cooling — [time]s");
    r.tickHudCooldowns(1000); // seeds the clock
    await r.activateHud("flip", "click");
    r.tickHudCooldowns(3500); // 2.5 s later
    expect(r.hudActions[0].cooldownRemainingMs).toBe(2500);
    await r.activateHud("flip", "wheel");
    expect(r.rejected.at(-1)?.message).toBe("Cooling — 2.5s");

    r.tickHudCooldowns(9000);
    expect(r.hudActions[0].cooldownRemainingMs).toBe(0);
    expect(await r.activateHud("flip", "click")).toBe(true);
    expect(r.executed).toEqual(["flip", "flip"]);
  });

  it("freezes while paused and never replays the paused time", async () => {
    const r = withFlip(5);
    r.tickHudCooldowns(0);
    await r.activateHud("flip", "click");
    r.tickHudCooldowns(1000); // 4 s left
    r.setHudCooldownsPaused(true);
    r.tickHudCooldowns(60_000); // a minute passes in the menu
    expect(r.hudActions[0].cooldownRemainingMs).toBe(4000);
    r.setHudCooldownsPaused(false);
    r.tickHudCooldowns(60_500);
    expect(r.hudActions[0].cooldownRemainingMs).toBe(3500);
  });

  it("is untouched by usesMax resets and by re-declaring the button", async () => {
    const r = withFlip(5);
    await r.activateHud("flip", "click");
    r.processHudActionTag("flip, Flip again, flip_action"); // same id, new label
    expect(r.hudActions[0]).toMatchObject({ label: "Flip again", cooldownSec: 5, cooldownRemainingMs: 5000 });
    r.processHudCooldownTag("flip, 2"); // shorter lock clamps a longer remainder
    expect(r.hudActions[0].cooldownRemainingMs).toBe(2000);
  });

  it("other refusals: disabled, no uses left, busy — with the plain message", async () => {
    const r = makeRegistry();
    r.processHudActionTag("scan, Scan, scan_action");
    r.setHudActionEnabled("scan", false);
    await r.activateHud("scan", "click");
    r.setHudActionEnabled("scan", true);
    r.processHudUsesTag("scan, 0");
    await r.activateHud("scan", "click");
    r.processHudUsesTag("scan, 1");
    r.state.inFlight = true;
    await r.activateHud("scan", "click");
    expect(r.rejected.map((x) => [x.reason, x.message])).toEqual([
      ["disabled", "Can't do this right now"],
      ["no-uses", "Can't do this right now"],
      ["busy", "Can't do this right now"],
    ]);
    expect(r.executed).toEqual([]);
  });
});

describe("setHudActionsEnabled (multi-id)", () => {
  it("applies one id or a comma list, warning per unknown id", () => {
    const { hudActions, processHudActionTag, setHudActionsEnabled } = makeRegistry();
    processHudActionTag("fire, Fire, fire_action");
    processHudActionTag("scan, Scan, scan_action");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    setHudActionsEnabled("fire, scan", false);
    expect(hudActions.map((a) => a.enabled)).toEqual([false, false]);
    setHudActionsEnabled("scan", true);
    expect(hudActions.map((a) => a.enabled)).toEqual([false, true]);
    setHudActionsEnabled("fire, ghost", true);
    expect(hudActions.map((a) => a.enabled)).toEqual([true, true]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ghost"));
    warn.mockRestore();
  });
});

describe("save round-trip of the HUD block", () => {
  it("keeps buttons, uses and a running cooldown; an old save restores to nothing", () => {
    const hudActions: HudAction[] = [
      {
        id: "flip", label: "Flip", targetKnot: "flip_action", direct: false, enabled: true,
        usesRemaining: 2, usesMax: 3, cooldownSec: 5, cooldownMessage: "Cooling — [time]s", cooldownRemainingMs: 3217.6,
      },
      {
        id: "go", label: "Go", targetKnot: "route", direct: true, enabled: false,
        usesRemaining: null, usesMax: null, cooldownSec: null, cooldownMessage: null, cooldownRemainingMs: 0,
      },
    ];
    const saved = JSON.parse(JSON.stringify(snapshotHudActions(hudActions)));
    expect(saved[0]).toMatchObject({ cooldown_remaining_ms: 3218, target_knot: "flip_action" });
    const restored = restoreHudActions(saved);
    expect(restored[0]).toEqual({ ...hudActions[0], cooldownRemainingMs: 3218 });
    expect(restored[1]).toEqual(hudActions[1]);

    expect(restoreHudActions(undefined)).toEqual([]);
    expect(restoreHudActions(null)).toEqual([]);
  });
});

describe("processSfxTag", () => {
  it("resolves the path literally from the story root (no implied media/) and plays on the sfx channel", () => {
    const playFile = vi.fn();
    const { processSfxTag } = makeRegistry({
      storyPath: "/stories/demo",
      soundPlayer: { playFile } as unknown as SoundPlayer,
    });

    processSfxTag("door_slam.ogg loop-ignored-tokens");
    expect(playFile).toHaveBeenLastCalledWith("/stories/demo/door_slam.ogg", "sfx");

    processSfxTag("media/door_slam.ogg");
    expect(playFile).toHaveBeenLastCalledWith("/stories/demo/media/door_slam.ogg", "sfx");

    // Leading "./" or "/" is story-relative, never filesystem-absolute.
    processSfxTag("/sounds/boom.ogg");
    expect(playFile).toHaveBeenLastCalledWith("/stories/demo/sounds/boom.ogg", "sfx");
    processSfxTag("./sounds\\boom.ogg");
    expect(playFile).toHaveBeenLastCalledWith("/stories/demo/sounds/boom.ogg", "sfx");
  });

  it("is a no-op without a sound player or a file token", () => {
    const playFile = vi.fn();
    const silent = makeRegistry({ soundPlayer: null });
    silent.processSfxTag("boom.ogg"); // no player — must not throw

    const noisy = makeRegistry({ soundPlayer: { playFile } as unknown as SoundPlayer });
    noisy.processSfxTag("   ");
    noisy.processSfxTag(undefined);
    expect(playFile).not.toHaveBeenCalled();
  });
});
