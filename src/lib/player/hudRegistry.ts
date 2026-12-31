// HUD action registration + sfx playback (SPLIT-P8c) — the # hud_action: /
// # hud_enable: / # hud_disable: / # hud_uses: tag handlers and the single
// # sfx: door. The `hudActions` $state array stays in the component
// (HudActionBar markup + executeHudAction read it) and reaches this module
// as a live proxy, so push/property writes remain reactive.
//
// Stays in StoryPlayer: `executeHudAction` (sandboxed/direct execution +
// rollback — it re-enters the advance pipeline) and the HUD toast state.

import { addLogEntry } from "$lib/stores/transparencyStore";
import { trackInFlight } from "$lib/inFlight";
import { parseHudActionValue } from "$lib/storyPlayerHelpers";
import type { SoundPlayer } from "$lib/sound";

export interface HudAction {
  id: string; // "fire"
  label: string; // "Fire Weapons"
  targetKnot: string; // "fire_action" (sandboxed action knot) or direct route target
  direct: boolean; // `-> knot` form: jump the real story there, no sandbox
  enabled: boolean;
  usesRemaining: number | null; // null = unlimited
  usesMax: number | null; // Reset value on knot change
  /** `# hud_cooldown:` — seconds the button locks after each successful fire
   *  (null = no cooldown). Survives knot changes: the HUD is always up. */
  cooldownSec: number | null;
  /** Author's lock message (`[time]` = seconds left); null = the default. */
  cooldownMessage: string | null;
  /** Milliseconds of lock left (0 = ready). Frozen while the game is paused. */
  cooldownRemainingMs: number;
}

/** The time token an author's cooldown message may contain. */
export const HUD_COOLDOWN_TIME_TOKEN = "[time]";

/** Where an activation came from — every one goes through `activateHud`. */
export type HudActivationSource = "click" | "key" | "chord" | "touch" | "pad" | "wheel";

export type HudUnavailableReason = "disabled" | "no-uses" | "cooldown" | "busy";

export type HudAvailability =
  | { usable: true }
  | { usable: false; reason: HudUnavailableReason; message: string };

/** The message for a click on a button that is simply off. */
export const HUD_UNAVAILABLE_MESSAGE = "Can't do this right now";

export interface ParsedHudCooldown {
  id: string;
  seconds: number;
  message: string | null;
}

/**
 * Parse `# hud_cooldown: id, seconds [, message]`. The message is the LAST
 * field and keeps any commas it contains. Null when the id is missing or the
 * seconds are not a positive finite number.
 */
export function parseHudCooldownValue(value: string): ParsedHudCooldown | null {
  const first = value.indexOf(",");
  if (first < 0) return null;
  const id = value.slice(0, first).trim();
  const rest = value.slice(first + 1);
  const second = rest.indexOf(",");
  const secondsRaw = (second < 0 ? rest : rest.slice(0, second)).trim();
  const message = second < 0 ? "" : rest.slice(second + 1).trim();
  if (!id || !/^\d+(\.\d+)?$/.test(secondsRaw)) return null;
  const seconds = Number(secondsRaw);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return { id, seconds, message: message || null };
}

/** Split a `# hud_enable:` / `# hud_disable:` value (`fire, scan`) into ids. */
export function parseHudIdList(value: string): string[] {
  return value.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
}

/** Seconds left to one decimal, rounded UP so a cooling button never says 0.0. */
export function formatCooldownTime(remainingMs: number): string {
  return (Math.ceil(Math.max(0, remainingMs) / 100) / 10).toFixed(1);
}

/** What a rejected click on a cooling button says. */
export function formatCooldownMessage(action: Pick<HudAction, "cooldownMessage" | "cooldownRemainingMs">): string {
  const time = formatCooldownTime(action.cooldownRemainingMs);
  if (!action.cooldownMessage) return `available in ${time} seconds`;
  return action.cooldownMessage.split(HUD_COOLDOWN_TIME_TOKEN).join(time);
}

/** 0 (just fired) … 1 (ready): how much of the sweep is filled. */
export function cooldownFill(action: Pick<HudAction, "cooldownSec" | "cooldownRemainingMs">): number {
  if (!action.cooldownSec || action.cooldownRemainingMs <= 0) return 1;
  return Math.min(1, Math.max(0, 1 - action.cooldownRemainingMs / (action.cooldownSec * 1000)));
}

/**
 * THE single answer to "can this button be pressed right now?" — the bar's
 * look, the word wheel's segments and the activation gate all read it, so a
 * new input path can never disagree with the others.
 */
export function hudAvailability(
  action: HudAction,
  opts: { inFlight: boolean }
): HudAvailability {
  if (!action.enabled) return { usable: false, reason: "disabled", message: HUD_UNAVAILABLE_MESSAGE };
  if (action.usesRemaining !== null && action.usesRemaining <= 0) {
    return { usable: false, reason: "no-uses", message: HUD_UNAVAILABLE_MESSAGE };
  }
  if (action.cooldownRemainingMs > 0) {
    return { usable: false, reason: "cooldown", message: formatCooldownMessage(action) };
  }
  if (opts.inFlight) return { usable: false, reason: "busy", message: HUD_UNAVAILABLE_MESSAGE };
  return { usable: true };
}

/** One HUD button as written into a save (`SaveSnapshot.hud`). */
export interface SavedHudAction {
  id: string;
  label: string;
  target_knot: string;
  direct: boolean;
  enabled: boolean;
  uses_remaining: number | null;
  uses_max: number | null;
  cooldown_sec: number | null;
  cooldown_message: string | null;
  cooldown_remaining_ms: number;
}

export function snapshotHudActions(actions: readonly HudAction[]): SavedHudAction[] {
  return actions.map((a) => ({
    id: a.id,
    label: a.label,
    target_knot: a.targetKnot,
    direct: a.direct,
    enabled: a.enabled,
    uses_remaining: a.usesRemaining,
    uses_max: a.usesMax,
    cooldown_sec: a.cooldownSec,
    cooldown_message: a.cooldownMessage,
    cooldown_remaining_ms: Math.max(0, Math.round(a.cooldownRemainingMs)),
  }));
}

export function restoreHudActions(saved: readonly SavedHudAction[] | null | undefined): HudAction[] {
  return (saved ?? []).map((s) => ({
    id: s.id,
    label: s.label,
    targetKnot: s.target_knot,
    direct: s.direct ?? false,
    enabled: s.enabled ?? true,
    usesRemaining: s.uses_remaining ?? null,
    usesMax: s.uses_max ?? null,
    cooldownSec: s.cooldown_sec ?? null,
    cooldownMessage: s.cooldown_message ?? null,
    cooldownRemainingMs: Math.max(0, s.cooldown_remaining_ms ?? 0),
  }));
}

export interface HudRegistryCtx {
  /** The component's live hudActions $state array proxy. */
  getHudActions(): HudAction[];
  getSoundPlayer(): SoundPlayer | null;
  /** The loaded story's absolute path (sfx paths are literal from it). */
  getStoryPath(): string | undefined;
  /** A HUD action's sandboxed run / direct route is mid-flight. */
  isInFlight(): boolean;
  /** Run the action (the gate has already passed). */
  execute(id: string): Promise<void>;
  /** A press was refused — surface `message` (bar feedback / wheel toast). */
  onRejected(id: string, message: string, reason: HudUnavailableReason, source: HudActivationSource): void;
}

export function createHudRegistry(ctx: HudRegistryCtx) {
  /**
   * Parse and register a HUD action.
   * `# hud_action: id, Label, action_knot` — sandboxed action knot.
   * `# hud_action: id, Label, -> knot`    — DIRECT: the button jumps the real
   * story straight to the knot (normal pipeline), no action knot needed.
   */
  function processHudActionTag(tagValue: string): void {
    const parsed = parseHudActionValue(tagValue);
    if (!parsed) {
      console.warn(`[HUD] Invalid hud_action format: "${tagValue}" — expected "id, Label, action_knot" or "id, Label, -> knot"`);
      return;
    }
    const { id, label, targetKnot, direct } = parsed;

    // Update existing action or add new one
    const hudActions = ctx.getHudActions();
    const existing = hudActions.find(a => a.id === id);
    if (existing) {
      existing.label = label;
      existing.targetKnot = targetKnot;
      existing.direct = direct;
      existing.enabled = true;
    } else {
      hudActions.push({
        id,
        label,
        targetKnot,
        direct,
        enabled: true,
        usesRemaining: null,
        usesMax: null,
        cooldownSec: null,
        cooldownMessage: null,
        cooldownRemainingMs: 0,
      });
    }

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'hud',
      severity: 'safe',
      source: 'story_player',
      message: `HUD action registered: ${label} (${id}) → ${targetKnot}${direct ? ' (direct route)' : ''}`,
      details: { id, label, targetKnot, direct },
    });
  }

  /**
   * Enable or disable a HUD action by id
   */
  function setHudActionEnabled(id: string, enabled: boolean): void {
    const action = ctx.getHudActions().find(a => a.id === id);
    if (action) {
      action.enabled = enabled;
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'hud',
        severity: 'safe',
        source: 'story_player',
        message: `HUD action ${enabled ? 'enabled' : 'disabled'}: ${action.label} (${id})`,
        details: { id, enabled },
      });
    } else {
      console.warn(`[HUD] Unknown action id for ${enabled ? 'enable' : 'disable'}: ${id}`);
    }
  }

  /** `# hud_enable:` / `# hud_disable:` — one id or a comma list (`fire, scan`). */
  function setHudActionsEnabled(value: string, enabled: boolean): void {
    for (const id of parseHudIdList(value)) setHudActionEnabled(id, enabled);
  }

  /**
   * `# hud_cooldown: id, seconds [, message]` — declare how long the button
   * locks after each successful fire. Re-declaring changes the length and
   * message but never restarts a running lock.
   */
  function processHudCooldownTag(tagValue: string): void {
    const parsed = parseHudCooldownValue(tagValue);
    if (!parsed) {
      console.warn(`[HUD] Invalid hud_cooldown format: "${tagValue}" — expected "id, seconds" or "id, seconds, message" (seconds > 0)`);
      return;
    }
    const action = ctx.getHudActions().find((a) => a.id === parsed.id);
    if (!action) {
      console.warn(`[HUD] Unknown action id for hud_cooldown: ${parsed.id}`);
      return;
    }
    action.cooldownSec = parsed.seconds;
    action.cooldownMessage = parsed.message;
    action.cooldownRemainingMs = Math.min(action.cooldownRemainingMs, parsed.seconds * 1000);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'hud',
      severity: 'safe',
      source: 'story_player',
      message: `HUD cooldown set: ${action.label} (${parsed.id}) — ${parsed.seconds}s`,
      details: { id: parsed.id, seconds: parsed.seconds, message: parsed.message },
    });
  }

  // --- Cooldown clock -------------------------------------------------------
  // One clock for every button, independent of knots and story timers. It
  // stores REMAINING milliseconds (not an end time), so pausing and saving
  // need no bookkeeping: while paused the remainder simply doesn't move.
  let lastTickMs: number | null = null;
  let cooldownsPaused = false;

  /** Freeze/unfreeze every cooldown (menus, dialogs, hidden UI, blur). */
  function setHudCooldownsPaused(paused: boolean): void {
    cooldownsPaused = paused;
  }

  /**
   * Advance every running cooldown to `nowMs` (a monotonic clock). Time that
   * passes while paused is discarded, never replayed on resume.
   */
  function tickHudCooldowns(nowMs: number): void {
    const dt = lastTickMs === null ? 0 : Math.max(0, nowMs - lastTickMs);
    lastTickMs = nowMs;
    if (cooldownsPaused || dt === 0) return;
    for (const action of ctx.getHudActions()) {
      if (action.cooldownRemainingMs <= 0) continue;
      action.cooldownRemainingMs = Math.max(0, action.cooldownRemainingMs - dt);
      if (action.cooldownRemainingMs === 0) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'hud',
          severity: 'safe',
          source: 'story_player',
          message: `HUD cooldown over: ${action.label} (${action.id}) is ready`,
          details: { id: action.id },
        });
      }
    }
  }

  /**
   * THE one activation path. Mouse, touch, the digit hold, Alt+digit,
   * controller A (a click) and the word wheel all land here: the gate
   * (`hudAvailability`) decides, a refusal is reported through `onRejected`,
   * and a pass starts the cooldown BEFORE the (async) action runs so a
   * double-press can't slip through while it executes.
   */
  async function activateHud(id: string, source: HudActivationSource): Promise<boolean> {
    const action = ctx.getHudActions().find((a) => a.id === id);
    if (!action) return false;
    const verdict = hudAvailability(action, { inFlight: ctx.isInFlight() });
    if (!verdict.usable) {
      if (verdict.reason === "cooldown") {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'hud',
          severity: 'safe',
          source: 'story_player',
          message: `HUD press refused (cooldown): ${action.label} (${id}) — ${verdict.message}`,
          details: { id, source, remainingMs: Math.round(action.cooldownRemainingMs) },
        });
      }
      ctx.onRejected(id, verdict.message, verdict.reason, source);
      return false;
    }
    if (action.cooldownSec) {
      action.cooldownRemainingMs = action.cooldownSec * 1000;
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'hud',
        severity: 'safe',
        source: 'story_player',
        message: `HUD cooldown started: ${action.label} (${id}) — ${action.cooldownSec}s`,
        details: { id, seconds: action.cooldownSec, source },
      });
    }
    // Covers the sandbox run AND the routed walk that follows it: a stall
    // report lists "HUD action <id>" when the walk it started never returned.
    await trackInFlight("player", `HUD action ${id}`, ctx.execute(id));
    return true;
  }

  /**
   * Set per-scene use limit from # hud_uses: id, count
   */
  function processHudUsesTag(tagValue: string): void {
    const parts = tagValue.split(',').map(s => s.trim());
    if (parts.length < 2) {
      console.warn(`[HUD] Invalid hud_uses format: "${tagValue}" — expected "id, count"`);
      return;
    }

    const [id, countStr] = parts;
    const count = parseInt(countStr, 10);
    if (isNaN(count) || count < 0) {
      console.warn(`[HUD] Invalid use count: ${countStr}`);
      return;
    }

    const action = ctx.getHudActions().find(a => a.id === id);
    if (action) {
      action.usesMax = count;
      action.usesRemaining = count;
    } else {
      console.warn(`[HUD] Unknown action id for hud_uses: ${id}`);
    }
  }

  /**
   * Play a sound effect from a # sfx: tag value. The single door for sfx
   * playback — called from the main advance pipeline and the HUD action loop.
   * Value is a file path (first whitespace-delimited token), literal from the
   * story root — `door.ogg` is `<story>/door.ogg`, `media/door.ogg` is
   * `<story>/media/door.ogg` (2026-10-11: `media/` is not implied). Leading
   * "./" and "/" mean story-relative, as everywhere in the media grammar.
   */
  function processSfxTag(tagValue: unknown): void {
    const soundPlayer = ctx.getSoundPlayer();
    if (!tagValue || !soundPlayer) return;
    const file = String(tagValue).trim().split(/\s+/)[0].replace(/\\/g, "/").replace(/^(\.?\/)+/, "");
    if (!file) return;
    const storyPath = ctx.getStoryPath();
    const url = storyPath ? `${storyPath.replace(/[\\/]+$/, "")}/${file}` : file;
    soundPlayer.playFile(url, 'sfx');
  }

  return {
    processHudActionTag,
    setHudActionEnabled,
    setHudActionsEnabled,
    processHudUsesTag,
    processHudCooldownTag,
    setHudCooldownsPaused,
    tickHudCooldowns,
    activateHud,
    processSfxTag,
  };
}
