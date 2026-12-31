// Story Stats Phase A persistence wiring for StoryPlayer.
// Extracted from StoryPlayer.svelte onMount (SPLIT-P3); behavior and
// transparency-log payloads unchanged.

import {
  storyStatSessionStart,
  storyStatLoadAll,
  storyStatSet,
  storyStatSetText,
  storyStatIncrement,
  storyStatUnlock,
  storyStatHas,
  storyStatRecordDeath,
  storyStatRecordCompletion,
  type StoryStats,
} from "$lib/bridge";
import { addLogEntry } from "$lib/stores/transparencyStore";
import type { InkEngine } from "$lib/inkEngine";

type StoryStatKind = "number" | "text";

/** Built-in stats are struct fields; text stats live in `texts` (1.4);
 *  everything else lives in counters. The map fields are serde-skipped when
 *  empty, so they can be absent from the IPC payload — hence the `?.`. */
function readStoryStatValue(
  stats: StoryStats,
  name: string,
  kind: StoryStatKind
): number | string {
  if (kind === "text") return stats.texts?.[name] ?? "";
  switch (name) {
    case "times_played": return stats.times_played;
    case "times_died": return stats.times_died;
    case "times_completed": return stats.times_completed;
    default: return stats.counters?.[name] ?? 0;
  }
}

/** Truncate a text value for a one-line transparency message; the full value
 *  rides in the entry's details. */
function previewText(value: string): string {
  return value.length > 80 ? `${value.slice(0, 80)}…` : value;
}

/**
 * Re-sync every declared STORY_STAT mirror VAR from stats.yaml.
 *
 * Called at session start (via initStoryStats) and again AFTER a save-slot
 * restore: engine.loadState() overwrites mirrors with snapshot-time values,
 * but STORY_STATs are permanent and rollback-immune — disk wins, matching how
 * .has()/.unlock() already read live.
 */
export async function resyncStoryStatMirrors(
  engine: InkEngine,
  storyId: string
): Promise<StoryStats | null> {
  const declaredStoryStats = engine.getStoryStats();
  if (declaredStoryStats.length === 0) return null;
  const kinds = engine.getStoryStatKinds();

  const stats = await storyStatLoadAll(storyId);
  for (const name of declaredStoryStats) {
    const value = readStoryStatValue(stats, name, kinds[name] ?? "number");
    const mirror = `_story_stat_${name}`;
    if (engine.getVariable(mirror) !== null) {
      engine.setVariable(mirror, value);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'safe',
        source: 'story_stats',
        message: `Mirror sync: ${mirror} = ${typeof value === "string" ? `"${previewText(value)}"` : value}`,
        details: { name, value }
      });
    }
  }
  return stats;
}

/**
 * Record a `# death:` (Agentic Ink 1.7): atomically bump the story-wide
 * `times_died` AND the bound character's run counter (one backend write),
 * then refresh the `_story_stat_times_died` mirror if the story declares it.
 * Runs regardless of STORY_STAT declarations — deaths are lifetime
 * bookkeeping in stats.yaml, permanent and immediate.
 * Fire-and-forget safe: failures log to the pane, never disturb play.
 */
export async function recordDeathStat(
  engine: InkEngine | null,
  storyId: string,
  characterId: string | null
): Promise<void> {
  try {
    const newVal = await storyStatRecordDeath(storyId, characterId);
    const mirror = "_story_stat_times_died";
    if (engine && engine.getVariable(mirror) !== null) {
      engine.setVariable(mirror, newVal);
    }
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'safe',
      source: 'story_stats',
      message: `Death recorded: times_died -> ${newVal}`,
      details: { storyId, characterId, newValue: newVal }
    });
  } catch (e) {
    console.warn('[StoryStats] Death record failed:', e);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'warning',
      source: 'story_stats',
      message: `Death record failed: ${e}`,
      details: { error: String(e) }
    });
  }
}

/**
 * Record a clean completion (END reached, no latched death, not a
 * resumed-at-END mount): atomically bump the story-wide `times_completed`
 * AND the bound character's run counter (one backend write — the
 * recordDeathStat twin), then refresh the `_story_stat_times_completed`
 * mirror if the story declares it. Runs regardless of STORY_STAT
 * declarations — completions are lifetime bookkeeping in stats.yaml,
 * app-driven (authors read the counter, never increment it).
 * Fire-and-forget safe: failures log to the pane, never disturb the end.
 */
export async function recordCompletionStat(
  engine: InkEngine | null,
  storyId: string,
  characterId: string | null
): Promise<void> {
  try {
    const newVal = await storyStatRecordCompletion(storyId, characterId);
    const mirror = "_story_stat_times_completed";
    if (engine && engine.getVariable(mirror) !== null) {
      engine.setVariable(mirror, newVal);
    }
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'safe',
      source: 'story_stats',
      message: `Completion recorded: times_completed -> ${newVal}`,
      details: { storyId, characterId, newValue: newVal }
    });
  } catch (e) {
    console.warn('[StoryStats] Completion record failed:', e);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'warning',
      source: 'story_stats',
      message: `Completion record failed: ${e}`,
      details: { error: String(e) }
    });
  }
}

/**
 * Story Stats session start + mirror sync + EXTERNAL handler registration:
 * 1. Bump times_played + last_played, set first_played if new — for EVERY
 *    story (lifetime bookkeeping drives the launcher's progress badges).
 * 2. Sync every declared STORY_STAT mirror VAR from disk so the first
 *    conditional read in the Ink sees the persisted value, not 0.
 * 3. Bind async EXTERNAL handlers that route writes through the bridge.
 *
 * Steps 2-3 are skipped when the story declares no STORY_STATs; step 1
 * always runs (gate split, character library phase 3 — previously stat-less
 * stories tracked nothing, so "times played" was unknowable for them).
 * The caller still runs engine.bindAsyncHandlers() afterwards.
 */
export async function initStoryStats(
  engine: InkEngine,
  storyId: string,
  characterId: string | null
): Promise<void> {
  const declaredStoryStats = engine.getStoryStats();
  const kinds = engine.getStoryStatKinds();

  const statsEngine = engine;
  try {
    await storyStatSessionStart(storyId, characterId);
    const stats =
      declaredStoryStats.length > 0 ? await resyncStoryStatMirrors(engine, storyId) : null;
    if (stats) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'safe',
        source: 'story_stats',
        message: `Session start: times_played ${stats.times_played} -> ${stats.times_played + 1}`,
        details: { storyId, characterId }
      });
    }
  } catch (e) {
    console.warn('[StoryStats] Session start / sync failed:', e);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'warning',
      source: 'story_stats',
      message: `Session start failed: ${e}`,
      details: { error: String(e) }
    });
  }

  // Mirror sync ran above only for declared stats; the EXTERNAL handlers
  // below only exist for stories that declare stats (the preprocessor only
  // injects the externals then). Stat-less stories are done after step 1.
  if (declaredStoryStats.length === 0) return;

  statsEngine.registerAsyncHandler("story_stat_set", async (name, value) => {
    // Text stats (1.4) route to the string command; the backend returns the
    // canonical (trimmed/capped) value, which we mirror back. Undeclared
    // names fall back to the runtime type of the value.
    const kind: StoryStatKind =
      kinds[String(name)] ?? (typeof value === "string" ? "text" : "number");
    if (kind === "text") {
      const stored = await storyStatSetText(storyId, String(name), String(value ?? ""));
      statsEngine.setVariable(`_story_stat_${name}`, stored);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'safe',
        source: 'story_stats',
        message: `Set: ${name} = "${previewText(stored)}"`,
        details: { name: String(name), value: stored }
      });
      return stored;
    }
    const newVal = await storyStatSet(storyId, String(name), Number(value));
    statsEngine.setVariable(`_story_stat_${name}`, newVal);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'safe',
      source: 'story_stats',
      message: `Set: ${name} = ${newVal}`,
      details: { name: String(name), value: newVal }
    });
    return newVal;
  });

  statsEngine.registerAsyncHandler("story_stat_increment", async (name, by) => {
    // Arithmetic on a text stat is a no-op (the preprocessor also warns at
    // compile time) — never let a string reach the numeric counters map.
    if (kinds[String(name)] === "text") {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'warning',
        source: 'story_stats',
        message: `Increment ignored: "${name}" is a text stat`,
        details: { name: String(name) }
      });
      return statsEngine.getVariable(`_story_stat_${name}`) ?? "";
    }
    const newVal = await storyStatIncrement(storyId, String(name), Number(by));
    statsEngine.setVariable(`_story_stat_${name}`, newVal);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'ink',
      severity: 'safe',
      source: 'story_stats',
      message: `Increment: ${name} += ${by} -> ${newVal}`,
      details: { name: String(name), delta: Number(by), newValue: newVal }
    });
    return newVal;
  });

  statsEngine.registerAsyncHandler("story_stat_unlock", async (name) => {
    const newlyUnlocked = await storyStatUnlock(storyId, String(name));
    if (newlyUnlocked) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'ink',
        severity: 'safe',
        source: 'story_stats',
        message: `Achievement unlocked: ${name}`,
        details: { achievement: String(name) }
      });
    }
    return newlyUnlocked;
  });

  statsEngine.registerAsyncHandler("story_stat_has", async (name) => {
    return await storyStatHas(storyId, String(name));
  });
}
