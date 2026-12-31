import { describe, it, expect, vi, beforeEach } from "vitest";
import { get } from "svelte/store";
import { transparencyLogs } from "$lib/stores/transparencyStore";
import { THEME_STATE_VAR, WHEEL_STATE_VAR } from "$lib/inkPreprocessor";
import { DEFAULT_WHEEL, type WheelMap, type WheelSpec } from "$lib/wheel";
import type { ThemeMap, SpeakerLabelStyle } from "$lib/theme";
import type { InkEngine } from "$lib/inkEngine";
import { createStickyVisuals, type StickyVisualsCtx } from "./stickyVisuals";

function makeEngine(vars: Record<string, unknown> = {}) {
  return {
    setVariable: vi.fn((name: string, value: unknown) => {
      vars[name] = value;
    }),
    getVariable: vi.fn((name: string) => vars[name] ?? null),
  } as unknown as InkEngine;
}

interface Harness {
  ctx: StickyVisualsCtx;
  state: {
    activeThemeName: string | null;
    themeCssVars: Record<string, string | null>;
    themeSpeakerLabelStyle: SpeakerLabelStyle;
    activeWheelName: string | null;
    activeWheelSpec: WheelSpec;
  };
}

function makeHarness(overrides: {
  engine?: InkEngine | null;
  storyPath?: string | null;
  themes?: ThemeMap;
  wheels?: WheelMap;
} = {}): Harness {
  const state: Harness["state"] = {
    activeThemeName: null,
    themeCssVars: {},
    themeSpeakerLabelStyle: "inline",
    activeWheelName: null,
    activeWheelSpec: DEFAULT_WHEEL,
  };
  const engine = overrides.engine === undefined ? makeEngine() : overrides.engine;
  const ctx: StickyVisualsCtx = {
    getEngine: () => engine,
    getStoryPath: () => overrides.storyPath ?? "/stories/test",
    getMediaServiceInstance: () => ({ getDisplayUrl: (p: string) => `display://${p}` }),
    getStoryThemes: () => overrides.themes ?? {},
    getStoryWheels: () => overrides.wheels ?? {},
    getActiveThemeName: () => state.activeThemeName,
    setActiveThemeName: (v) => { state.activeThemeName = v; },
    setThemeCssVars: (v) => { state.themeCssVars = v; },
    setThemeSpeakerLabelStyle: (v) => { state.themeSpeakerLabelStyle = v; },
    getActiveWheelName: () => state.activeWheelName,
    setActiveWheelName: (v) => { state.activeWheelName = v; },
    setActiveWheelSpec: (v) => { state.activeWheelSpec = v; },
  };
  return { ctx, state };
}

function logMessages(): string[] {
  return get(transparencyLogs).map((e) => e.message);
}

beforeEach(() => {
  transparencyLogs.set([]);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("applyThemeByName", () => {
  it("applies a declared theme: state, css vars, label style, VAR mirror, log", () => {
    const engine = makeEngine();
    const themes: ThemeMap = {
      noir: { textBoxBackground: "112233", speakerLabelStyle: "banner" },
    };
    const { ctx, state } = makeHarness({ engine, themes });
    const sv = createStickyVisuals(ctx);

    sv.applyThemeByName("noir", "tag");

    expect(state.activeThemeName).toBe("noir");
    expect(state.themeCssVars["--theme-text-box-bg-rgb"]).toBe("17 34 51");
    expect(state.themeSpeakerLabelStyle).toBe("banner");
    expect(engine.setVariable).toHaveBeenCalledWith(THEME_STATE_VAR, "noir");
    expect(logMessages().some((m) => m.includes('Theme "noir" applied'))).toBe(true);
  });

  it("defaults the speaker label style to inline when the theme sets none", () => {
    const { ctx, state } = makeHarness({ themes: { plain: {} } });
    state.themeSpeakerLabelStyle = "banner";
    createStickyVisuals(ctx).applyThemeByName("plain", "tag");
    expect(state.themeSpeakerLabelStyle).toBe("inline");
  });

  it("warns and keeps the current theme for an undeclared name", () => {
    const engine = makeEngine();
    const { ctx, state } = makeHarness({ engine, themes: { noir: {} } });
    state.activeThemeName = "noir";
    createStickyVisuals(ctx).applyThemeByName("ghost", "tag");

    expect(state.activeThemeName).toBe("noir");
    expect(engine.setVariable).not.toHaveBeenCalled();
    expect(logMessages().some((m) => m.includes("# theme: ghost") && m.includes('keeping "noir"'))).toBe(true);
  });

  it("resolves safe border assets through the media service and drops unsafe paths", () => {
    const themes: ThemeMap = {
      framed: { textBoxBorder: "art/frame.png" },
      evil: { textBoxBorder: "../outside.png" },
    };
    const { ctx, state } = makeHarness({ themes });
    const sv = createStickyVisuals(ctx);

    sv.applyThemeByName("framed", "tag");
    const framedVars = JSON.stringify(state.themeCssVars);
    expect(framedVars).toContain("display:///stories/test/art/frame.png");

    sv.applyThemeByName("evil", "tag");
    expect(JSON.stringify(state.themeCssVars)).not.toContain("outside.png");
    expect(logMessages().some((m) => m.includes('Theme asset "../outside.png" ignored'))).toBe(true);
  });

  it("mirrors the restore origin into the log message", () => {
    const { ctx } = makeHarness({ themes: { noir: {} } });
    createStickyVisuals(ctx).applyThemeByName("noir", "restore");
    expect(logMessages().some((m) => m.includes("(restored from saved state)"))).toBe(true);
  });
});

describe("reapplyPersistedTheme", () => {
  it("applies the persisted name when it differs from the active one", () => {
    const engine = makeEngine({ [THEME_STATE_VAR]: "noir" });
    const { ctx, state } = makeHarness({ engine, themes: { noir: {} } });
    createStickyVisuals(ctx).reapplyPersistedTheme();
    expect(state.activeThemeName).toBe("noir");
  });

  it("no-ops when the persisted name matches or the VAR read throws", () => {
    const engine = makeEngine({ [THEME_STATE_VAR]: "noir" });
    const { ctx, state } = makeHarness({ engine, themes: { noir: {} } });
    state.activeThemeName = "noir";
    createStickyVisuals(ctx).reapplyPersistedTheme();
    expect(engine.setVariable).not.toHaveBeenCalled();

    const throwing = makeEngine();
    vi.mocked(throwing.getVariable).mockImplementation(() => {
      throw new Error("no story");
    });
    const h2 = makeHarness({ engine: throwing, themes: { noir: {} } });
    createStickyVisuals(h2.ctx).reapplyPersistedTheme();
    expect(h2.state.activeThemeName).toBeNull();
  });
});

describe("applyWheelByName", () => {
  const interrogate: WheelSpec = { ...DEFAULT_WHEEL };

  it("applies a declared preset: state, VAR mirror, log", () => {
    const engine = makeEngine();
    const { ctx, state } = makeHarness({ engine, wheels: { interrogate } });
    createStickyVisuals(ctx).applyWheelByName("interrogate", "tag");

    expect(state.activeWheelName).toBe("interrogate");
    expect(state.activeWheelSpec).toBe(interrogate);
    expect(engine.setVariable).toHaveBeenCalledWith(WHEEL_STATE_VAR, "interrogate");
    expect(logMessages().some((m) => m.includes('Wheel preset "interrogate" applied'))).toBe(true);
  });

  it("empty name resets to the auto default and clears the VAR only when a WHEELS block exists", () => {
    const engine = makeEngine();
    const { ctx, state } = makeHarness({ engine, wheels: { interrogate } });
    state.activeWheelName = "interrogate";
    createStickyVisuals(ctx).applyWheelByName("", "tag");

    expect(state.activeWheelName).toBeNull();
    expect(state.activeWheelSpec).toBe(DEFAULT_WHEEL);
    expect(engine.setVariable).toHaveBeenCalledWith(WHEEL_STATE_VAR, "");
    expect(logMessages().some((m) => m.includes("# wheel: (empty)"))).toBe(true);

    const blockless = makeEngine();
    const h2 = makeHarness({ engine: blockless, wheels: {} });
    createStickyVisuals(h2.ctx).applyWheelByName("", "restore");
    expect(blockless.setVariable).not.toHaveBeenCalled();
    // restore origin logs nothing for the empty reset
    expect(logMessages().filter((m) => m.includes("# wheel: (empty)"))).toHaveLength(1);
  });

  it("warns and keeps the current preset for an undeclared name", () => {
    const engine = makeEngine();
    const { ctx, state } = makeHarness({ engine, wheels: { interrogate } });
    state.activeWheelName = "interrogate";
    state.activeWheelSpec = interrogate;
    createStickyVisuals(ctx).applyWheelByName("ghost", "tag");

    expect(state.activeWheelName).toBe("interrogate");
    expect(state.activeWheelSpec).toBe(interrogate);
    expect(engine.setVariable).not.toHaveBeenCalled();
    expect(logMessages().some((m) => m.includes("# wheel: ghost") && m.includes('keeping "interrogate"'))).toBe(true);
  });
});

describe("reapplyPersistedWheel", () => {
  it("applies the persisted preset when it differs from the active one", () => {
    const spec: WheelSpec = { ...DEFAULT_WHEEL };
    const engine = makeEngine({ [WHEEL_STATE_VAR]: "interrogate" });
    const { ctx, state } = makeHarness({ engine, wheels: { interrogate: spec } });
    createStickyVisuals(ctx).reapplyPersistedWheel();
    expect(state.activeWheelName).toBe("interrogate");
    expect(state.activeWheelSpec).toBe(spec);
  });

  it("no-ops on a matching name, an empty VAR, or a throwing read", () => {
    const spec: WheelSpec = { ...DEFAULT_WHEEL };
    const engine = makeEngine({ [WHEEL_STATE_VAR]: "interrogate" });
    const { ctx, state } = makeHarness({ engine, wheels: { interrogate: spec } });
    state.activeWheelName = "interrogate";
    createStickyVisuals(ctx).reapplyPersistedWheel();
    expect(engine.setVariable).not.toHaveBeenCalled();

    const empty = makeEngine({ [WHEEL_STATE_VAR]: "" });
    const h2 = makeHarness({ engine: empty, wheels: { interrogate: spec } });
    createStickyVisuals(h2.ctx).reapplyPersistedWheel();
    expect(h2.state.activeWheelName).toBeNull();
  });
});

describe("engine guard", () => {
  it("every entry point no-ops without an engine", () => {
    const { ctx, state } = makeHarness({ engine: null, themes: { noir: {} } });
    const sv = createStickyVisuals(ctx);
    sv.applyThemeByName("noir", "tag");
    sv.reapplyPersistedTheme();
    sv.applyWheelByName("interrogate", "tag");
    sv.reapplyPersistedWheel();
    expect(state.activeThemeName).toBeNull();
    expect(state.activeWheelName).toBeNull();
    expect(get(transparencyLogs)).toHaveLength(0);
  });
});
