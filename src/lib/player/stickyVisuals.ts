// Sticky visual application — themes + wheel presets (SPLIT-P5b).
//
// Owns the # theme: / # wheel: application logic and the engine-VAR
// mirroring (THEME_STATE_VAR / WHEEL_STATE_VAR) that makes both sticky
// across engine-state snapshots. The markup-facing reactive state
// (themeCssVars, themeSpeakerLabelStyle, activeWheelSpec, ...) deliberately
// stays in StoryPlayer — this module reads/writes it through the ctx
// accessors, so markup and the DOM test contract are untouched. The theme
// and wheel maps (populated once at story load from the preprocessor
// blocks) also stay component-owned and arrive through getters.

import { addLogEntry } from "$lib/stores/transparencyStore";
import {
  themeToCssVars,
  isSafeThemeAssetPath,
  type ThemeMap,
  type SpeakerLabelStyle,
} from "$lib/theme";
import { THEME_STATE_VAR, WHEEL_STATE_VAR } from "$lib/inkPreprocessor";
import { DEFAULT_WHEEL, type WheelMap, type WheelSpec } from "$lib/wheel";
import type { InkEngine } from "$lib/inkEngine";

/** The media-service surface needed to resolve theme assets to URLs. */
export interface ThemeAssetResolverService {
  getDisplayUrl(path: string): string;
}

export interface StickyVisualsCtx {
  getEngine(): InkEngine | null;
  /** The loaded story's folder path (null before load). */
  getStoryPath(): string | null;
  /** Component's MediaService instance (captured at init, reset on destroy). */
  getMediaServiceInstance(): ThemeAssetResolverService;
  getStoryThemes(): ThemeMap;
  getStoryWheels(): WheelMap;
  // Markup-facing reactive state — stays $state in StoryPlayer.
  getActiveThemeName(): string | null;
  setActiveThemeName(v: string | null): void;
  setThemeCssVars(v: Record<string, string | null>): void;
  setThemeSpeakerLabelStyle(v: SpeakerLabelStyle): void;
  getActiveWheelName(): string | null;
  setActiveWheelName(v: string | null): void;
  setActiveWheelSpec(v: WheelSpec): void;
}

export function createStickyVisuals(ctx: StickyVisualsCtx) {
  /**
   * Resolve a theme asset (border / pattern image) to a displayable URL.
   * Confined to the story folder by construction: only safe story-relative
   * paths resolve; anything else warns and drops the property (the rest of
   * the theme still applies).
   */
  function resolveThemeAsset(relativePath: string): string | null {
    const storyPath = ctx.getStoryPath();
    if (!storyPath) return null;
    if (!isSafeThemeAssetPath(relativePath)) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'warning',
        source: 'theme',
        message: `Theme asset "${relativePath}" ignored — theme images must be story-relative paths (no leading /, no .., no URLs)`,
        details: { relativePath },
      });
      return null;
    }
    return ctx.getMediaServiceInstance().getDisplayUrl(`${storyPath}/${relativePath}`);
  }

  /**
   * Apply a named theme (the # theme: tag handler, also the restore path).
   * Sticky GLOBAL: the theme stays active across knot changes until the next
   * # theme: tag. Unknown names warn and play — the current theme keeps.
   * The applied name is mirrored to the injected _agentic_theme Ink VAR so it
   * persists inside every engine-state snapshot and restores with it.
   */
  function applyThemeByName(name: string, origin: 'tag' | 'restore'): void {
    const engine = ctx.getEngine();
    if (!engine) return;
    const storyThemes = ctx.getStoryThemes();
    const activeThemeName = ctx.getActiveThemeName();
    if (!(name in storyThemes)) {
      console.warn(`[Theme] Unknown theme "${name}" — keeping ${activeThemeName ?? 'app default'}`);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'warning',
        source: 'theme',
        message: `# theme: ${name} — not declared in the /* THEMES: */ block; keeping ${activeThemeName ? `"${activeThemeName}"` : 'the app default'}`,
        details: { requested: name, declared: Object.keys(storyThemes) },
      });
      return;
    }
    const spec = storyThemes[name];
    ctx.setActiveThemeName(name);
    ctx.setThemeCssVars(themeToCssVars(spec, resolveThemeAsset));
    ctx.setThemeSpeakerLabelStyle(spec.speakerLabelStyle ?? 'inline');
    // Mirror into the Ink state for save/restore. The VAR is injected whenever
    // a THEMES block exists, and applyThemeByName is unreachable without one
    // (storyThemes would be empty) — the try guards a story loaded from
    // pre-preprocessed JSON where injection never ran.
    try {
      engine.setVariable(THEME_STATE_VAR, name);
    } catch (e) {
      console.warn('[Theme] Could not persist theme name to Ink state:', e);
    }
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'safe',
      source: 'theme',
      message: `Theme "${name}" applied${origin === 'restore' ? ' (restored from saved state)' : ''} — sticks until the next # theme: tag`,
      details: { theme: name, ...spec },
    });
  }

  /**
   * Reapply the persisted theme after an engine-state load (session restore,
   * HUD sandbox rollback). A restored state carries the _agentic_theme VAR
   * but will not replay the # theme: tag that set it.
   */
  function reapplyPersistedTheme(): void {
    const engine = ctx.getEngine();
    if (!engine) return;
    let persisted: unknown = null;
    try {
      persisted = engine.getVariable(THEME_STATE_VAR);
    } catch {
      return;
    }
    if (typeof persisted === 'string' && persisted && persisted !== ctx.getActiveThemeName()) {
      applyThemeByName(persisted, 'restore');
    }
  }

  /**
   * Apply a named wheel preset (the # wheel: tag handler, also the restore
   * path) — the applyThemeByName pattern. Sticky GLOBAL until the next
   * # wheel: tag; an EMPTY name resets to the zero-effort auto default
   * (DEFAULT_WHEEL, all-LLM fill). Unknown names warn and play. The applied
   * name is mirrored to the injected _agentic_wheel Ink VAR so it persists
   * inside every engine-state snapshot and restores with it.
   */
  function applyWheelByName(name: string, origin: 'tag' | 'restore'): void {
    const engine = ctx.getEngine();
    if (!engine) return;
    const storyWheels = ctx.getStoryWheels();
    const activeWheelName = ctx.getActiveWheelName();
    if (!name) {
      ctx.setActiveWheelName(null);
      ctx.setActiveWheelSpec(DEFAULT_WHEEL);
      // The VAR only exists when a WHEELS block does; a bare # wheel: in a
      // blockless story is a valid no-op reset.
      if (Object.keys(storyWheels).length > 0) {
        try {
          engine.setVariable(WHEEL_STATE_VAR, "");
        } catch (e) {
          console.warn('[Wheel] Could not persist wheel reset to Ink state:', e);
        }
      }
      if (origin === 'tag') {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'ink',
          severity: 'safe',
          source: 'wheel',
          message: '# wheel: (empty) — reset to the auto default wheel',
          details: {},
        });
      }
      return;
    }
    if (!(name in storyWheels)) {
      console.warn(`[Wheel] Unknown wheel preset "${name}" — keeping ${activeWheelName ?? 'auto default'}`);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'warning',
        source: 'wheel',
        message: `# wheel: ${name} — not declared in the /* WHEELS: */ block; keeping ${activeWheelName ? `"${activeWheelName}"` : 'the auto default'}`,
        details: { requested: name, declared: Object.keys(storyWheels) },
      });
      return;
    }
    ctx.setActiveWheelName(name);
    ctx.setActiveWheelSpec(storyWheels[name]);
    try {
      engine.setVariable(WHEEL_STATE_VAR, name);
    } catch (e) {
      console.warn('[Wheel] Could not persist wheel name to Ink state:', e);
    }
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'safe',
      source: 'wheel',
      message: `Wheel preset "${name}" applied${origin === 'restore' ? ' (restored from saved state)' : ''} — sticks until the next # wheel: tag`,
      details: { wheel: name },
    });
  }

  /**
   * Reapply the persisted wheel preset after an engine-state load (session
   * restore, HUD sandbox rollback) — the reapplyPersistedTheme pattern.
   */
  function reapplyPersistedWheel(): void {
    const engine = ctx.getEngine();
    if (!engine) return;
    let persisted: unknown = null;
    try {
      persisted = engine.getVariable(WHEEL_STATE_VAR);
    } catch {
      return;
    }
    if (typeof persisted === 'string' && persisted && persisted !== ctx.getActiveWheelName()) {
      applyWheelByName(persisted, 'restore');
    }
  }

  return {
    applyThemeByName,
    reapplyPersistedTheme,
    applyWheelByName,
    reapplyPersistedWheel,
  };
}

export type StickyVisuals = ReturnType<typeof createStickyVisuals>;
