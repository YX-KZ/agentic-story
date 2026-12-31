/**
 * Save provenance.
 *
 * Every snapshot records which versions produced it (`SaveSnapshot.versions`)
 * so a save made against one story/engine can be recognized after the story
 * or the engine changes. This module builds that block at capture time and
 * decides, at load time, what to do with it:
 *
 *   - no `versions` block (every save written before 2026-10-11) → load
 *     exactly as before, no warning;
 *   - ink save-state format newer (or older) than this build reads, or the
 *     run's Agentic Ink schema newer than this build supports → REFUSE before
 *     any load attempt, with a clear message; the save file is never touched;
 *   - story content hash differs → still load, with a yellow Transparency
 *     warning naming saved vs current `_version` + hash; if inkjs then
 *     rejects the state, the error screen says the story was updated since
 *     the save instead of showing a generic failure.
 *
 * Pure functions only (no stores, no bridge) — StoryPlayer owns the wiring.
 */

import type { Story } from "$lib/bridge";
import type { SaveSnapshot, SaveVersions } from "./saveTypes";

/** inkjs upstream release the vendored fork tracks. Mirrors
 *  `src/lib/ink/UPSTREAM_VERSION` (pinned by saveVersions.test.ts). */
export const INKJS_UPSTREAM_VERSION = "2.3.2";

/** The fork's `StoryState.kInkSaveStateVersion` — the `inkSaveVersion` this
 *  build writes into `ink_state`, and the newest it can read. Pinned against
 *  the runtime engine by saveVersions.test.ts. */
export const INK_SAVE_STATE_VERSION = 10;

/** The fork's `StoryState.kMinCompatibleLoadVersion`. */
export const INK_MIN_LOADABLE_SAVE_STATE_VERSION = 8;

/** The parts of a loaded story that provenance reads. */
export type StoryVersionSource = Pick<Story, "metadata"> & { content_hash?: string | null };

/** What the running build + the story on disk look like right now. */
export interface CurrentVersions {
  story_hash: string | null;
  story_version: string | null;
  max_supported_schema: string | null;
  app: string | null;
}

export function currentVersionsFor(
  story: StoryVersionSource,
  appVersion: string | null,
): CurrentVersions {
  return {
    story_hash: story.content_hash ?? null,
    story_version: story.metadata?.version ?? null,
    max_supported_schema: story.metadata?.schema_compatibility?.maximum_supported ?? null,
    app: appVersion,
  };
}

/** The `versions` block for a snapshot captured now. */
export function buildSaveVersions(
  story: StoryVersionSource,
  appVersion: string | null,
): SaveVersions {
  const compat = story.metadata?.schema_compatibility;
  return {
    app: appVersion,
    inkjs: INKJS_UPSTREAM_VERSION,
    ink_save_state: INK_SAVE_STATE_VERSION,
    story_schema: story.metadata?.agentic_ink_schema ?? null,
    effective_schema: compat?.effective ?? null,
    max_supported_schema: compat?.maximum_supported ?? null,
    story_version: story.metadata?.version ?? null,
    story_hash: story.content_hash ?? null,
  };
}

function parseSchema(value: string | null | undefined): [number, number] | null {
  const m = /^\s*(\d+)\.(\d+)\s*$/.exec(value ?? "");
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** a > b for "major.minor" schema strings; false when either is unparsable. */
function schemaNewer(a: string | null | undefined, b: string | null | undefined): boolean {
  const pa = parseSchema(a);
  const pb = parseSchema(b);
  if (!pa || !pb) return false;
  return pa[0] !== pb[0] ? pa[0] > pb[0] : pa[1] > pb[1];
}

/** "v3 · 1a2b3c4d" — the author's `_version` plus a short content hash. */
export function describeStoryVersion(version: string | null, hash: string | null): string {
  const label = version ? `v${version}` : "unversioned";
  const short = hash ? hash.replace(/^[a-z0-9]+:/, "").slice(0, 8) : null;
  return short ? `${label} · ${short}` : label;
}

export interface StoryChange {
  saved_version: string | null;
  current_version: string | null;
  saved_hash: string | null;
  current_hash: string | null;
  saved_app: string | null;
  current_app: string | null;
}

export type SaveCompatibility =
  | { kind: "ok" }
  | { kind: "story_changed"; message: string; change: StoryChange }
  | { kind: "refuse"; message: string };

/**
 * Decide how to treat a snapshot before restoring it. Never mutates the
 * snapshot; the caller never writes the save on any of these paths.
 */
export function assessSaveCompatibility(
  snapshot: Pick<SaveSnapshot, "versions">,
  current: CurrentVersions,
): SaveCompatibility {
  const saved = snapshot.versions;
  if (!saved || typeof saved !== "object") return { kind: "ok" };

  const untouched = "The save file was not changed.";
  const madeWith = saved.app ? ` (saved with Agentic Story ${saved.app})` : "";

  const format = saved.ink_save_state;
  if (typeof format === "number" && Number.isFinite(format)) {
    if (format > INK_SAVE_STATE_VERSION) {
      return {
        kind: "refuse",
        message:
          `This save was made by a newer version of Agentic Story${madeWith}: its story state uses ` +
          `ink save format ${format}, and this version reads up to ${INK_SAVE_STATE_VERSION}. ` +
          `Update the app to continue it. ${untouched}`,
      };
    }
    if (format < INK_MIN_LOADABLE_SAVE_STATE_VERSION) {
      return {
        kind: "refuse",
        message:
          `This save was made by an older version of Agentic Story${madeWith} whose story state ` +
          `(ink save format ${format}) this version can no longer read (oldest supported: ` +
          `${INK_MIN_LOADABLE_SAVE_STATE_VERSION}). ${untouched}`,
      };
    }
  }

  const max = current.max_supported_schema;
  const runSchema = [saved.effective_schema, saved.story_schema].find((s) => schemaNewer(s, max));
  if (runSchema) {
    return {
      kind: "refuse",
      message:
        `This save was played under Agentic Ink ${runSchema}${madeWith}, and this version of ` +
        `Agentic Story supports up to Agentic Ink ${max}. Update the app to continue it. ${untouched}`,
    };
  }

  if (saved.story_hash && current.story_hash && saved.story_hash !== current.story_hash) {
    const change: StoryChange = {
      saved_version: saved.story_version ?? null,
      current_version: current.story_version,
      saved_hash: saved.story_hash,
      current_hash: current.story_hash,
      saved_app: saved.app ?? null,
      current_app: current.app,
    };
    return {
      kind: "story_changed",
      change,
      message:
        `Story changed since this save — saved ${describeStoryVersion(change.saved_version, change.saved_hash)}, ` +
        `now ${describeStoryVersion(change.current_version, change.current_hash)}. Loading it anyway.`,
    };
  }

  return { kind: "ok" };
}

/** The error-screen text when inkjs rejects a save whose story changed. */
export function storyUpdatedLoadError(change: StoryChange, cause: unknown): string {
  const saved = describeStoryVersion(change.saved_version, change.saved_hash);
  const now = describeStoryVersion(change.current_version, change.current_hash);
  const reason = cause instanceof Error ? cause.message : String(cause);
  return (
    `This story was updated since this save was made (saved: ${saved}; now: ${now}), and the ` +
    `save no longer fits the new version, so it can't be continued. Start a new game, or put ` +
    `the earlier version of the story back to continue it. The save file was not changed. ` +
    `(Engine: ${reason})`
  );
}

/** True when a listed save was made against different story content than
 *  the story on disk now (slot-list marker). Saves without a recorded hash
 *  are never marked. */
export function isSaveFromChangedStory(
  savedHash: string | null | undefined,
  currentHash: string | null | undefined,
): boolean {
  return !!savedHash && !!currentHash && savedHash !== currentHash;
}

let appVersionCache: string | null = null;

/** The running app's version (Tauri package version), cached after the first
 *  successful read; null when unavailable (tests, or an IPC failure). */
export async function readAppVersion(): Promise<string | null> {
  if (appVersionCache) return appVersionCache;
  try {
    const { getVersion } = await import("@tauri-apps/api/app");
    const version = await getVersion();
    if (typeof version === "string" && version) appVersionCache = version;
    return appVersionCache;
  } catch {
    return null;
  }
}
