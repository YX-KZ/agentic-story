// Media controller (SPLIT-P6a) — the unified media resolver and everything
// downstream of it: playlist state + cycling, the # shot: selector, video
// segment/loop handlers, image handlers, and the media-aware text-box
// placement machine's imperative half.
//
// The markup-facing media $state (currentImage/Video/Effect/Fit/Transition,
// previousImage, mediaFailure, the video controls, naturals, placement trio,
// persistentMedia, playlist + cursor, and the playerEl/videoElement
// bind:this handles) deliberately stays in StoryPlayer — this module reads
// and writes it through ctx accessors, so the .media-layer markup and the
// mounted-test DOM contract are untouched. The three placement $effects
// also stay in the component (they observe non-media state too); they call
// schedulePlacementUpdate()/cancelPlacementRaf() here.
//
// Module-owned (non-markup-facing) cursors: the folder-default playlist key
// + persistent cursor, the folder-default flag, and the placement rAF
// handle. `lastLoadedStickyMedia` stays in the component — applyTagEffects'
// sticky guard and the outfit VAR writers touch it directly.
//
// The outfit seam is two ctx callbacks (getActiveOutfitFolderForSlot,
// resolveOutfitSlot) the component wires — no module-to-module import, so
// the media↔outfit reference cycle never materializes.

import { addLogEntry } from "$lib/stores/transparencyStore";
import {
  nextPlaylistIndex,
  randomPlaylistIndex,
  pathInAllowedFolders,
  normalizeMediaPath,
  hasMediaExtension,
  hasVideoExtension,
  buildScopeTiers,
  resolveExplicitMediaFile,
  mediaKindForType,
  filterVisualMedia,
  visualKindOfPath,
  type ScopeTiers,
  type MediaService,
  type VisualMediaKind,
} from "$lib/mediaService";
import { planVideoMedia } from "$lib/videoPlanner";
import { shouldLoopVideo } from "$lib/mediaLoop";
import { unsupportedMediaExtension } from "$lib/mediaFormats";
import { MEDIA_EFFECT_NAMES, parseMediaEffects } from "$lib/mediaEffects";
import {
  decodeFailure,
  mediaFilePath,
  notFoundFailure,
  unsupportedFormatFailure,
  type MediaFailure,
} from "./mediaFailure";
import { planMedia } from "$lib/mediaPlanner";
import {
  parseTimeString,
  resolveTextPlacement,
  buildDefaultPlaylist,
  resolveFolderPlaylistCursor,
  type TextPlacement,
  type PlaylistTier,
  type MediaOptions,
} from "$lib/storyPlayerHelpers";
import {
  selectShot,
  selectShotByEmbedding,
  shotCandidateText,
  type ShotCandidate,
  type ShotResult,
} from "$lib/shotSelector";
import type { Character, Story, StoryMedia } from "$lib/bridge";
import { getClipStatus, searchMedia, readDescriptionMap, embedRank } from "$lib/bridge";

/** `# shot:` candidates handed to the ranker after a scoped CLIP pre-filter. */
const SHOT_CLIP_POOL = 20;
/** `# shot:` pool cap when CLIP is unavailable (each candidate costs a text embed). */
const SHOT_POOL_CAP_WITHOUT_CLIP = 200;
/** `# media_per_line:` without `# media_count:` — hits a `# media:` search keeps
 *  as the reaction pool (a whole character folder like the bundled Sarah's 31). */
const PER_LINE_POOL = 30;

/** How a caption-matched pick is scoped (resolveShot). */
interface ShotResolveOptions {
  /** Rank inside this pool (a `# media:` search playlist) instead of the speaker's folder. */
  pool?: StoryMedia[];
  /** Which tag asked — names the Transparency row. */
  source?: "shot" | "media_per_line";
}
import type { InkEngine, DialogueBeatInfo } from "$lib/inkEngine";
import type { StoryTags } from "$lib/inkTagRegistry";

/** The slice of the component's character-slot state the library rebuild needs. */
export interface MediaSlotsState {
  slots: Record<string, { definition: Character | null } | undefined>;
}

export interface MediaControllerCtx {
  getEngine(): InkEngine | null;
  getStory(): Story | null;
  /** Component's MediaService instance (captured at init, reset on destroy). */
  getMediaServiceInstance(): MediaService;
  /** The component's live characterSlots $state proxy (SPLIT-P8e). */
  getCharacterSlots(): MediaSlotsState;
  /** The prop-based fallback character (SPLIT-P8e). */
  getCharacter(): Character | null;
  getCurrentTags(): StoryTags;
  getDialogueBeat(): DialogueBeatInfo;
  /** resolveShot's deferred-resolution staleness guard. */
  getPipelineEpoch(): number;
  getCharacterForSpeaker(speaker?: string): Character | null;
  // Outfit port — component-wired callbacks (the outfit controller's after
  // SPLIT-P6b), so media↔outfit stays acyclic.
  getActiveOutfitFolderForSlot(slotName: string): string | null;
  resolveOutfitSlot(
    outfitFor: string | undefined,
    speaker: string | undefined
  ): { slotName: string } | null;
  // Markup-facing media $state — stays in StoryPlayer.
  getCurrentImage(): string | null;
  setCurrentImage(v: string | null): void;
  getCurrentVideo(): string | null;
  setCurrentVideo(v: string | null): void;
  /** The "Can't decode / Can't find" notice drawn where the media would be;
   *  null when media shows normally. */
  setMediaFailure(v: MediaFailure | null): void;
  setPreviousImage(v: string | null): void;
  setCurrentTransition(v: string | null): void;
  getVideoStartTime(): number | null;
  setVideoStartTime(v: number | null): void;
  getVideoEndTime(): number | null;
  setVideoEndTime(v: number | null): void;
  getVideoLoopMode(): boolean | number;
  setVideoLoopMode(v: boolean | number): void;
  getVideoLoopCount(): number;
  setVideoLoopCount(v: number): void;
  getVideoElement(): HTMLVideoElement | null;
  setCurrentEffect(v: string | null): void;
  getCurrentFit(): string;
  setCurrentFit(v: string): void;
  getMediaNaturalW(): number | null;
  setMediaNaturalW(v: number | null): void;
  getMediaNaturalH(): number | null;
  setMediaNaturalH(v: number | null): void;
  getTextPlacement(): TextPlacement;
  setTextPlacement(v: TextPlacement): void;
  getSideColumnPx(): number | null;
  setSideColumnPx(v: number | null): void;
  getLetterboxBandPx(): number | null;
  setLetterboxBandPx(v: number | null): void;
  getPlacementPin(): TextPlacement | null;
  getPlayerEl(): HTMLDivElement | null;
  getPersistentMedia(): boolean;
  setPersistentMedia(v: boolean): void;
  getMediaPlaylist(): StoryMedia[];
  setMediaPlaylistItems(v: StoryMedia[]): void;
  getMediaPlaylistIndex(): number;
  setMediaPlaylistIndex(v: number): void;
  /** The # media: sticky-tag latch — component-owned (applyTagEffects and
   *  the outfit VAR writers touch it directly). */
  setLastLoadedStickyMedia(v: string | null): void;
  /** textReveal's post-placement capacity remeasure. */
  reconcileTextCapacityAfterResize(): void;
  /** New pixels landed under the frosted panes (image load, video metadata,
   *  transition end): make every backdrop-filter in the player recapture its
   *  snapshot. WebKit otherwise keeps the previous picture under the glass
   *  after a same-size <img src> swap until something relayouts. */
  refreshBackdrops(): void;
}

export function createMediaController(ctx: MediaControllerCtx) {
  // Persistent cursor for the outfit-folder DEFAULT playlist. clearMediaState()
  // empties mediaPlaylist on every knot change, so without this the folder
  // playlist rebuilds at index 0 each knot and # media_next always lands on the
  // same image (only outfit-layer changes look different). Keyed by folder — a
  // new layer or story root restarts the cursor; a live search/explicit playlist
  // is not folder-default and doesn't touch it.
  let folderPlaylistKey: string | null = null;
  let folderPlaylistCursor = 0;
  let mediaPlaylistIsFolderDefault = false;

  // Lazy descriptions (2026-10-03): the library holds sidecar *paths* only.
  // Every description read for a candidate (planner top-k, # shot: pool,
  // exact match) lands here so cycling a playlist can fill
  // last_media_description without another bridge call; a miss reads on demand.
  const descriptionCache = new Map<string, string>();
  const rememberDescriptions = (map: Map<string, string>) => {
    for (const [path, text] of map) descriptionCache.set(path, text);
  };
  /** Path of the item `displayMediaItem` showed last (guards the deferred read). */
  let lastDisplayedItemPath: string | null = null;

  // rAF handle for the placement debounce (cancelPlacementRaf is the
  // component ResizeObserver effect's cleanup seam).
  let placementRaf = 0;

  /** Write the author-readable last_media_* result variables. */
  function setMediaResultVariables(
    path: string,
    filename: string,
    confidence: number,
    description: string,
    candidatesList: string,
    reasoning: string,
    source: string,
    scoreSource: string,
  ): void {
    const engine = ctx.getEngine();
    if (!engine) return;
    try {
      engine.setVariable("last_media_path", path);
      engine.setVariable("last_media_filename", filename);
      engine.setVariable("last_media_confidence", confidence);
      engine.setVariable("last_media_was_generated", false);
      engine.setVariable("last_media_description", description);
      engine.setVariable("last_media_candidates", candidatesList);
      engine.setVariable("last_media_reasoning", reasoning);
      engine.setVariable("last_media_source", source);
      engine.setVariable("last_media_score_source", scoreSource);
    } catch {
      // Variables may not be declared in the story - that's fine
    }
  }

  /** Clear last_media_* (failed search, or media torn down). */
  function resetMediaResultVariables(): void {
    setMediaResultVariables("", "", 0, "", "", "", "none", "none");
  }

  /** Expose the playlist cursor to the story (1-based index for authors). */
  function writeMediaPlaylistVars(): void {
    const engine = ctx.getEngine();
    if (!engine) return;
    const mediaPlaylist = ctx.getMediaPlaylist();
    try {
      engine.setVariable("media_playlist_count", mediaPlaylist.length);
      engine.setVariable("media_playlist_index", mediaPlaylist.length > 0 ? ctx.getMediaPlaylistIndex() + 1 : 0);
    } catch {
      // Variables may not be declared in the story - that's fine
    }
  }

  /** Replace the playlist + cursor and publish the count/index vars. */
  function setMediaPlaylist(items: StoryMedia[]): void {
    ctx.setMediaPlaylistItems(items);
    ctx.setMediaPlaylistIndex(0);
    // A search/explicit/empty playlist is not the outfit-folder default, so it
    // must not read or write the persistent folder cursor.
    mediaPlaylistIsFolderDefault = false;
    writeMediaPlaylistVars();
  }

  /** Show (or clear, with null) the in-place media failure notice. A failure
   *  also goes to the console and the Transparency Pane — never silent.
   *  `details.path` is the file's real path (`mediaFilePath`), never the
   *  display URL: the pane offers to show that file in the file manager. */
  function showMediaFailure(failure: MediaFailure | null, details: Record<string, unknown> = {}): void {
    ctx.setMediaFailure(failure);
    if (!failure) return;
    ctx.setMediaNaturalW(null);
    ctx.setMediaNaturalH(null);
    console.warn(`[Media] ${failure.title}${failure.detail ? ` — ${failure.detail}` : ""}`);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'media',
      severity: 'warning',
      source: 'media_layer',
      message: failure.detail ? `${failure.title} — ${failure.detail}` : failure.title,
      details: { file: failure.file, ...details },
    });
  }

  /** Display a playlist item: swap the image/video and refresh last_media_*. */
  function displayMediaItem(item: StoryMedia): void {
    const url = ctx.getMediaServiceInstance().getDisplayUrl(item.path);
    ctx.setMediaFailure(null);
    if (item.media_type === "Video") {
      ctx.setCurrentImage(null);
      ctx.setCurrentVideo(url);
    } else {
      ctx.setCurrentVideo(null);
      ctx.setCurrentImage(url);
    }
    const cached = descriptionCache.get(item.path);
    lastDisplayedItemPath = item.path;
    setMediaResultVariables(url, item.filename, 1.0, cached ?? "", "", "Playlist item.", "playlist", "playlist");
    writeMediaPlaylistVars();
    if (cached === undefined && item.description_path) {
      // Outfit-folder default playlists and transitions show images the
      // planner never read; fetch the sidecar now and refresh the result
      // variables once it lands (the image itself is already up). Skipped
      // when another item has been shown in the meantime.
      void readDescriptionMap([item.path]).then((map) => {
        rememberDescriptions(map);
        const text = map.get(item.path);
        if (text && lastDisplayedItemPath === item.path) {
          setMediaResultVariables(url, item.filename, 1.0, text, "", "Playlist item.", "playlist", "playlist");
        }
      });
    }
  }

  /**
   * Build a default playlist when none is active, trying tiers until one holds
   * indexed files (mirrors the search door's broadening so an empty outfit
   * layer folder is never a dead end): (1) the speaker's active outfit layer
   * folder, (2) the speaker's character folder + story media, (3) all indexed
   * media. Lets media_next() flip through a character's looks out of the box.
   * Returns fresh=true when the cursor restarted for a new folder set — the
   * caller then shows the FIRST image instead of advancing past it.
   *
   * `kind` (from a `# media_type:` riding the directive) restricts the pool:
   * an active playlist holding other kinds is narrowed to that kind (a search
   * playlist keeps its order; nothing left → the folder default), and the
   * folder default is built from that kind only — tiers are tried against the
   * typed files, so a folder with photos but no videos doesn't win a video
   * request. Audio is never in a playlist.
   */
  function ensureMediaPlaylist(kind: VisualMediaKind | null = null): { fresh: boolean } {
    const current = ctx.getMediaPlaylist();
    if (current.length > 0) {
      if (!kind || current.every((m) => m.media_type === kind)) return { fresh: false };
      if (!mediaPlaylistIsFolderDefault) {
        const kept = current.filter((m) => m.media_type === kind);
        if (kept.length > 0) {
          setMediaPlaylist(kept);
          return { fresh: true };
        }
      }
      // Folder default of mixed kinds, or a search with none of this kind:
      // rebuild the folder default for the requested kind below.
    }
    const mediaService = ctx.getMediaServiceInstance();
    const story = ctx.getStory();
    const norm = (p: string) => p.replace(/\\/g, "/");
    const speaker = ctx.getCurrentTags().speaker as string | undefined;
    const outfitFolder = speaker ? ctx.getActiveOutfitFolderForSlot(speaker) : null;
    const char = speaker ? ctx.getCharacterForSpeaker(speaker) : null;
    const charPath = char ? norm(char.path) : null;
    const storyPath = story ? norm(story.path) : null;

    const tiers: PlaylistTier[] = [];
    if (outfitFolder) tiers.push([norm(outfitFolder)]);
    const broad = [charPath, storyPath].filter((f): f is string => f !== null);
    if (broad.length > 0) tiers.push(broad);
    tiers.push(null); // all indexed media — last resort

    const built = buildDefaultPlaylist(filterVisualMedia(mediaService.getImages(), kind), tiers, storyPath);
    ctx.setMediaPlaylistItems(built.files);
    mediaPlaylistIsFolderDefault = true;
    // Restore the saved cursor for this folder set so # media_next keeps
    // advancing ACROSS knot changes (clearMediaState empties the playlist every
    // knot) instead of re-deriving the same index. A different folder set —
    // e.g. an # outfit_series layer change — restarts at 0 (fresh). A typed
    // pool is its own set (same folders, different files).
    const cursor = resolveFolderPlaylistCursor(
      kind ? `${built.key}#${kind}` : built.key,
      folderPlaylistKey,
      folderPlaylistCursor,
      built.files.length
    );
    ctx.setMediaPlaylistIndex(cursor.index);
    folderPlaylistKey = cursor.key;
    folderPlaylistCursor = cursor.cursor;
    writeMediaPlaylistVars();
    return { fresh: cursor.fresh };
  }

  /** Warn (console + pane) when every playlist tier came up empty, so an author
   *  sees why the screen stayed black instead of guessing. `directive` names the
   *  tag that fired (# media_next / # media_random). */
  function warnEmptyMediaPlaylist(directive: string, kind: VisualMediaKind | null = null): void {
    const what = kind === "Video" ? "videos" : "images";
    const typed = kind ? ` (# media_type: ${kind === "Video" ? "video" : "photo"})` : "";
    console.warn(`[Media] ${directive}: no indexed ${what} to cycle${typed} (outfit layer, character, and story folders are all empty)`);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'media',
      severity: 'warning',
      source: 'media_playlist',
      message: `${directive}: no indexed ${what} in the outfit layer, character, or story folders${typed} — nothing to display`,
      details: { speaker: ctx.getCurrentTags().speaker ?? null, folderKey: folderPlaylistKey, kind }
    });
  }

  /** Advance the playlist cursor by delta (wrapping) and show that item.
   *  `mediaType` is a `# media_type:` value riding the directive (see
   *  ensureMediaPlaylist). */
  function cycleMedia(delta: number, mediaType?: string | null): void {
    const kind = mediaKindForType(mediaType);
    const { fresh } = ensureMediaPlaylist(kind);
    const mediaPlaylist = ctx.getMediaPlaylist();
    if (mediaPlaylist.length === 0) {
      warnEmptyMediaPlaylist(delta < 0 ? '# media_prev' : '# media_next', kind);
      return;
    }
    // A freshly (re)built playlist starts ON its first image; advancing by
    // delta here would skip it (a new outfit layer's first look was never shown).
    const nextIndex = nextPlaylistIndex(ctx.getMediaPlaylistIndex(), fresh ? 0 : delta, mediaPlaylist.length);
    ctx.setMediaPlaylistIndex(nextIndex);
    displayMediaItem(mediaPlaylist[nextIndex]);
    // Persist the cursor only for the folder-default playlist so it survives the
    // clearMediaState() on the next knot change.
    if (mediaPlaylistIsFolderDefault) {
      folderPlaylistCursor = nextIndex;
    }
  }

  /** Pick a RANDOM item from the playlist and show it, avoiding an immediate
   *  repeat when the pool holds 2+ items. Draws from whatever pool is active —
   *  a # media: search's valid hits, or (when none exists) the speaker's outfit
   *  stage folder rebuilt by ensureMediaPlaylist(). Unlike cycleMedia it ignores
   *  the `fresh` flag: a random pick is random even on a freshly built pool. */
  function randomMedia(mediaType?: string | null): void {
    const kind = mediaKindForType(mediaType);
    ensureMediaPlaylist(kind);
    const mediaPlaylist = ctx.getMediaPlaylist();
    if (mediaPlaylist.length === 0) {
      warnEmptyMediaPlaylist('# media_random', kind);
      return;
    }
    const nextIndex = randomPlaylistIndex(mediaPlaylist.length, ctx.getMediaPlaylistIndex());
    ctx.setMediaPlaylistIndex(nextIndex);
    displayMediaItem(mediaPlaylist[nextIndex]);
    // Keep # media_next continuing from where random landed (folder default only).
    if (mediaPlaylistIsFolderDefault) {
      folderPlaylistCursor = nextIndex;
    }
  }

  /**
   * Resolve which media folders to search based on media_from tag and current
   * speaker. Thin adapter over the pure `buildScopeTiers` scope matrix in
   * mediaService.ts — this
   * function only classifies the request:
   *
   *   media_from: story     → kind "story" (story media only: the whole
   *                           story folder minus its characters/ cast)
   *   media_from: {slot}    → kind "slot" — slot lookup FIRST (precedence),
   *                           the story's slot name, never the character id
   *   media_from: {folder}  → kind "storyFolder" — story-relative subfolder;
   *                           leading "/" or "./" and trailing "/" accepted
   *                           ("/forest" ≡ "forest/", never filesystem-absolute)
   *   speaker set           → kind "speaker"
   *   neither               → kind "none" (story media only)
   *
   * Out-of-grammar values — Windows drive paths (`C:\…`), scheme forms
   * (`user:…`), an unknown slot with no matching story folder — warn to the
   * Transparency Pane and return null → search all folders.
   */
  function resolveAllowedFolders(
    mediaFrom: string | null,
    speaker: string | undefined
  ): ScopeTiers | null {
    return resolveMediaScope(mediaFrom, speaker).tiers;
  }

  /**
   * The full scope classification behind resolveAllowedFolders: the tiers
   * plus the character the request is scoped to (the `# media_from: <slot>`
   * character, else the speaker's) and that character's worn outfit layer.
   * The explicit-file lookup uses the character for a path's second step
   * and for ranking duplicate hits. `media_from: story` / a story folder /
   * no speaker → no character. An unresolved `media_from` keeps the
   * speaker's character (warn-and-play: search-all tiers).
   */
  function resolveMediaScope(
    mediaFrom: string | null,
    speaker: string | undefined
  ): {
    tiers: ScopeTiers | null;
    charPath: string | null;
    outfitFolder: string | null;
  } {
    const outfitFolderForSlot = (slot: string | undefined): string | null =>
      slot ? ctx.getActiveOutfitFolderForSlot(slot) : null;
    const charPathFor = (slot: string | undefined): string | null => {
      if (!slot) return null;
      const c = ctx.getCharacterForSpeaker(slot);
      return c ? c.path : null;
    };
    const speakerScoped = (tiers: ScopeTiers | null) => {
      const charPath = charPathFor(speaker);
      return { tiers, charPath, outfitFolder: charPath ? outfitFolderForSlot(speaker) : null };
    };
    const unscoped = (tiers: ScopeTiers | null) => ({ tiers, charPath: null, outfitFolder: null });

    const warnUnresolvedMediaFrom = (reason: string) => {
      console.warn(`[Media] Unresolved media_from: "${mediaFrom}" (${reason}) — searching all`);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "media",
        severity: "warning",
        source: "media_from",
        message:
          `# media_from: "${mediaFrom}" not resolved (${reason}) — searching all folders. ` +
          `Accepted values: "story", a character slot name, or a story-relative subfolder.`,
        details: { mediaFrom },
      });
    };

    const storyPath = ctx.getStory()?.path ?? null;

    if (mediaFrom) {
      if (mediaFrom === "story") return unscoped(buildScopeTiers({ kind: "story", storyPath }));
      // Windows drive paths are out of the 1.0 grammar: the search library
      // only covers story + loaded-character folders, so they can never match
      // an indexed candidate. A leading "/" is NOT absolute here — it means
      // story-relative, handled by the storyFolder branch below.
      if (/^[A-Za-z]:[\\/]/.test(mediaFrom)) {
        warnUnresolvedMediaFrom("Windows drive paths are not supported");
        return speakerScoped(null);
      }
      // Slot lookup first (precedence), then story-relative subfolder.
      const slotCharPath = charPathFor(mediaFrom);
      if (slotCharPath) {
        const outfitFolder = outfitFolderForSlot(mediaFrom);
        return {
          tiers: buildScopeTiers({ kind: "slot", charPath: slotCharPath, outfitFolder }),
          charPath: slotCharPath,
          outfitFolder,
        };
      }
      // Not a known slot. A "scheme:path" form (e.g. user:vacation/) isn't
      // resolved here yet → fall back to search-all. Otherwise treat it as a
      // story-relative subfolder appended to the story root (e.g. "workout/"
      // for sorting backgrounds or close-up elements).
      if (!mediaFrom.includes(":") && storyPath) {
        const tiers = buildScopeTiers({
          kind: "storyFolder",
          storyPath,
          storySubfolder: mediaFrom,
        });
        if (tiers) return unscoped(tiers);
      }
      warnUnresolvedMediaFrom(
        mediaFrom.includes(":") ? "scheme forms are not supported yet" : "unknown slot"
      );
      return speakerScoped(null);
    }

    if (speaker) {
      const charPath = charPathFor(speaker);
      const outfitFolder = outfitFolderForSlot(speaker);
      return {
        tiers: buildScopeTiers({ kind: "speaker", charPath, storyPath, outfitFolder }),
        charPath,
        outfitFolder: charPath ? outfitFolder : null,
      };
    }

    return unscoped(buildScopeTiers({ kind: "none", storyPath }));
  }

  /** Roots of every loaded character (slot definitions + the prop character). */
  function loadedCharacterRoots(): string[] {
    const roots = new Set<string>();
    const add = (c: Character | null | undefined) => {
      if (c) roots.add(c.path);
    };
    for (const slot of Object.values(ctx.getCharacterSlots().slots)) add(slot?.definition ?? null);
    add(ctx.getCharacter());
    return [...roots];
  }

  /** Short folder label for Transparency messages (last path segment of each). */
  function folderLabel(folders: string[] | null): string {
    return folders
      ? folders.map((f) => normalizeMediaPath(f).replace(/\/+$/, "").split("/").pop()).join(" + ")
      : "every loaded folder";
  }

  /**
   * Explicit file (source WITH an extension) → the scope-aware lookup in
   * `resolveExplicitMediaFile`, plus its Transparency rows: green for the
   * rung that resolved it, yellow for an out-of-scope (tier-3) hit and for
   * duplicates (listing them and the winner).
   */
  function resolveExplicitFile(sourceStr: string, mediaFrom: string | null): StoryMedia | null {
    const mediaService = ctx.getMediaServiceInstance();
    const speaker = ctx.getCurrentTags().speaker as string | undefined;
    const scope = resolveMediaScope(mediaFrom, speaker);
    const norm = (p: string) => normalizeMediaPath(p).replace(/\/+$/, "");
    const scopedChar = scope.charPath ? norm(scope.charPath) : null;
    const resolution = resolveExplicitMediaFile(sourceStr, mediaService.getImages(), {
      tiers: scope.tiers,
      storyPath: ctx.getStory()?.path ?? null,
      charPath: scope.charPath,
      outfitFolder: scope.outfitFolder,
      otherCharPaths: loadedCharacterRoots().filter((r) => norm(r) !== scopedChar),
    });
    const now = () => new Date().toISOString();
    const baseDetails = { query: sourceStr, mediaFrom, speaker: speaker ?? null, searched: resolution.searched };
    const item = resolution.item;

    if (!item) {
      console.warn(
        `[Media] "${sourceStr}" — file not found. Checked: ${resolution.searched.join(" → ") || "nothing (no story or character folder)"}.`,
      );
      return null;
    }

    const where =
      resolution.form === "path"
        ? resolution.tier === 1 ? "under the story folder" : "under the character folder"
        : resolution.outsideScope
          ? "outside the search scope"
          : `in tier ${resolution.tier} (${folderLabel(resolution.folders)})`;

    if (resolution.outsideScope && scope.tiers) {
      const inScope = [scope.tiers.primary, ...(scope.tiers.fallback !== scope.tiers.primary ? [scope.tiers.fallback] : [])];
      addLogEntry({
        timestamp: now(),
        category: "media",
        severity: "warning",
        source: "media_file",
        message:
          `"${sourceStr}" found outside scope (not in ${inScope.map(folderLabel).join(" or ")}) — ` +
          `showing ${item.path}. Move it into the speaker's folder or story media, or set # media_from:.`,
        details: { ...baseDetails, path: item.path, tier: resolution.tier },
      });
    } else {
      addLogEntry({
        timestamp: now(),
        category: "media",
        severity: "safe",
        source: "media_file",
        message: `File "${sourceStr}" resolved ${where}: ${item.path}`,
        details: { ...baseDetails, path: item.path, tier: resolution.tier, form: resolution.form },
      });
    }

    if (resolution.duplicates.length > 1) {
      const others = resolution.duplicates.slice(1).map((m) => m.path);
      addLogEntry({
        timestamp: now(),
        category: "media",
        severity: "warning",
        source: "media_file",
        message:
          `"${sourceStr}" matches ${resolution.duplicates.length} files ${where} — showing ${item.path}; ` +
          `also: ${others.join(", ")}. Name it by a story- or character-relative path to pick one.`,
        details: { ...baseDetails, winner: item.path, duplicates: resolution.duplicates.map((m) => m.path) },
      });
    }
    return item;
  }

  /**
   * The single media resolution + display engine:
   *   - unsupported format → "Can't decode" notice.
   *   - source WITH an extension → explicit file, no image search
   *     (resolveExplicitFile): a "/" path tries <story>/X (literal — no
   *     implied media/), then the scoped character's <character>/X exactly; a bare name walks the scope
   *     ladder (tier 1 → tier 2 → every loaded folder, warned). Missing →
   *     "Can't find" notice.
   *   - source WITHOUT an extension → description search (planMedia /
   *     planVideoMedia) in tier 1; no accepted pick (none, or below
   *     media_threshold) broadens once to tier 2. No filename guessing —
   *     "bench04" is the description "bench", not a file lookup.
   *
   * Applies every # media_* option and sets all last_media_* result variables.
   */
  async function resolveAndApplyMedia(query: string, opts: MediaOptions): Promise<void> {
    if (!ctx.getEngine()) return;
    const mediaService = ctx.getMediaServiceInstance();
    const sourceStr = query.trim();
    if (!sourceStr) return;

    const mediaTransition = opts.transition ?? null;
    const mediaEffect = opts.effect ?? null;
    const mediaLoop = opts.loop ?? null;
    const mediaStart = opts.start ?? null;
    const mediaEnd = opts.end ?? null;
    const mediaPersistent = opts.persistent;
    const mediaThreshold = opts.threshold;
    const mediaNot = opts.not ?? null;
    const mediaFrom = opts.from ?? null;
    const mediaType = opts.type ?? null;
    const mediaFit = opts.fit ?? null;
    // Pool mode (1.16): # media_count: or # media_per_line: wants the search's
    // hits as a playlist in CLIP order, no ranker LLM call.
    const perLine = ctx.getCurrentTags().media_per_line === "true";
    const poolMode = opts.count !== undefined || perLine;
    const poolTopK = poolMode ? (opts.count ?? PER_LINE_POOL) : undefined;

    console.log('[Media] source:', sourceStr, 'media count:', mediaService.getImages().length);

    // Shared extension lists (pinned to the Rust canon) — the old inline regex
    // silently missed bmp/tiff.
    const hasExtension = hasMediaExtension(sourceStr);
    const isVideo = hasVideoExtension(sourceStr);

    let matchedPath: string | null = null;
    let matchedFilename = "";
    let matchedScore = 0;
    let matchedDescription = "";
    let matchedMediaType: string | null = null;
    let matchedCandidates = "";
    let matchedReasoning = "";
    let matchedSource = "none";
    let matchedScoreSource = "none";
    // Playlist seed: the resolved item + (for semantic searches) the ordered
    // valid candidates that survived CLIP + the LLM blocker.
    let resolvedItem: StoryMedia | null = null;
    let validList: StoryMedia[] = [];
    // Set when the planner failed only because the LLM's labels couldn't be
    // resolved back to paths (round-trip failure) — keep the current media
    // instead of clearing to black.
    let keepCurrentOnMiss = false;

    // Reset result variables immediately so failed searches don't report stale values.
    resetMediaResultVariables();

    // A named file in a format the player never shows (tiff, heic, svg, mkv…)
    // gets the in-place notice — not a silent fall-through to semantic search.
    const unsupportedExt = unsupportedMediaExtension(sourceStr);
    if (unsupportedExt) {
      ctx.setCurrentImage(null);
      ctx.setCurrentVideo(null);
      setMediaPlaylist([]);
      showMediaFailure(unsupportedFormatFailure(sourceStr, unsupportedExt), { query: sourceStr });
      return;
    }

    if (hasExtension) {
      // Explicit file reference — no image search. Scope-aware: a bare name
      // walks the same tiers the description search uses; a "/" path tries
      // the story root (literally), then the scoped character's folder (no
      // suffix match).
      const exactMatch = resolveExplicitFile(sourceStr, mediaFrom);
      if (exactMatch) {
        matchedPath = mediaService.getDisplayUrl(exactMatch.path);
        matchedFilename = exactMatch.filename;
        matchedScore = 1.0;
        // Lazy descriptions: one read for the one file named.
        if (!descriptionCache.has(exactMatch.path) && exactMatch.description_path) {
          rememberDescriptions(await readDescriptionMap([exactMatch.path]));
        }
        matchedDescription = descriptionCache.get(exactMatch.path) ?? "";
        matchedMediaType = exactMatch.media_type;
        matchedReasoning = "Exact file match.";
        matchedSource = "exact";
        matchedScoreSource = "exact";
        resolvedItem = exactMatch;
        console.log('[Media] Exact match:', exactMatch.filename);
      } else {
        matchedReasoning = "Exact file not found.";
      }
    } else {
      // Semantic query — CLIP narrows, LLM refines. No filename guessing.
      const resolved = resolveAllowedFolders(mediaFrom, ctx.getCurrentTags().speaker as string | undefined);
      const allImages = mediaService.getImages();
      // # media_type: restricts the OUTCOME, not just the candidate list: a
      // photo search never shows a video and a video search never an image.
      // Videos have no image-index rows, so `video` routes to the text-ranked
      // video planner instead of CLIP.
      const mediaKind = mediaKindForType(mediaType);
      const library = mediaKind ? filterVisualMedia(allImages, mediaKind) : allImages;
      const kindLabel = mediaKind === "Video" ? "video" : "photo";

      const applyTypeFilter = (list: StoryMedia[]): StoryMedia[] =>
        mediaKind ? filterVisualMedia(list, mediaKind) : list;

      // Collect exclusions from media_not tag
      const exclude = mediaNot
        ? mediaNot.split(",").map((t: string) => t.trim()).filter((t: string) => t.length > 0)
        : undefined;

      // The story root as a scope folder means story media — its
      // characters/ cast is excluded (pathInAllowedFolders with storyPath).
      const storyRootPath = ctx.getStory()?.path ?? null;

      // One search pass against a folder tier (cross-OS-safe, boundary-guarded
      // filter → CLIP → single LLM pass).
      const searchTier = async (folders: string[] | null) => {
        const tierCandidates = applyTypeFilter(
          folders ? library.filter((m) => pathInAllowedFolders(m.path, folders, storyRootPath)) : library
        );
        // No candidate descriptions are passed: the planner reads the sidecars
        // of its CLIP top-k itself (lazy descriptions). The video planner reads
        // the in-scope videos' sidecars the same lazy way.
        const result = mediaKind === "Video"
          ? await planVideoMedia(sourceStr, tierCandidates, { exclude })
          : await planMedia(sourceStr, {
              negative: mediaNot ?? undefined,
              exclude,
              sceneContext: ctx.getDialogueBeat().beat,
              clipOnly: false,
              allowedFolders: folders ?? undefined,
              topK: poolTopK,
              poolOnly: poolMode,
            });
        if (result.description && result.path) descriptionCache.set(result.path, result.description);
        for (const c of result.validCandidates ?? []) {
          if (c.description) descriptionCache.set(c.path, c.description);
        }
        return { result, tierCandidates };
      };

      // The outfit layer (primary) is exclusive, but never a dead end: start
      // from the fallback scope outright when the layer holds nothing.
      let tierFolders: string[] | null = resolved ? resolved.primary : null;
      let usedFallback = false;
      if (
        resolved &&
        resolved.fallback !== resolved.primary &&
        !library.some((m) => pathInAllowedFolders(m.path, resolved.primary, storyRootPath))
      ) {
        tierFolders = resolved.fallback;
        usedFallback = true;
      }

      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'media',
        severity: 'safe',
        source: 'media_folder',
        message: `Searching: ${tierFolders ? tierFolders.map(f => f.split('/').pop()).join(' + ') : 'all folders'}${usedFallback ? ' (outfit layer empty — broadened)' : ''}${mediaKind ? ` (${kindLabel}s only)` : ''}`,
        details: { mediaFrom, mediaType, speaker: ctx.getCurrentTags().speaker, folders: tierFolders, usedFallback }
      });

      type PassResult = Awaited<ReturnType<typeof searchTier>>["result"];
      interface PassVerdict {
        /** What this pass would show; null = no accepted pick. */
        accepted: { item: StoryMedia | null; path: string; filename: string; mediaType: string; viaPath: boolean } | null;
        /** The pass picked something, but it scored below # media_threshold. */
        belowThreshold: boolean;
        /** A pick dropped for being the wrong # media_type: kind. */
        dropReason: string | null;
      }

      // Judge one pass. A pick below # media_threshold is "no accepted
      // pick" exactly like a miss — it broadens to tier 2 the same way.
      const judgePass = (r: PassResult, cands: StoryMedia[]): PassVerdict => {
        const none: PassVerdict = { accepted: null, belowThreshold: false, dropReason: null };
        if (r.source === "none" || !r.filename) return none;
        const below = mediaThreshold !== undefined && r.confidence < mediaThreshold;
        const logBelow = () => {
          console.log('[Media] Match below threshold:', r.confidence, '<', mediaThreshold);
          addLogEntry({
            timestamp: new Date().toISOString(),
            category: 'media',
            severity: 'safe',
            source: 'media_planner',
            message: `Media match below threshold: "${r.filename}" (${r.confidence.toFixed(2)} < ${mediaThreshold})`,
            details: { query: sourceStr, result: r }
          });
        };
        const matched =
          cands.find(m => m.path === r.path) ??
          cands.find(m => m.filename === r.filename);
        if (matched) {
          if (below) {
            logBelow();
            return { ...none, belowThreshold: true };
          }
          return {
            ...none,
            accepted: { item: matched, path: matched.path, filename: matched.filename, mediaType: matched.media_type, viaPath: false },
          };
        }
        if (r.path && mediaKind && visualKindOfPath(r.path) !== mediaKind) {
          // Off-library pick of the wrong kind — never show a photo for a
          // video request (or the reverse).
          return { ...none, dropReason: `Dropped "${r.filename}": not a ${kindLabel} (# media_type: ${mediaType}).` };
        }
        if (r.path) {
          if (below) {
            logBelow();
            return { ...none, belowThreshold: true };
          }
          return {
            ...none,
            accepted: {
              item: null,
              path: r.path,
              filename: r.filename,
              mediaType: hasVideoExtension(r.path) ? "Video" : "Image",
              viaPath: true,
            },
          };
        }
        return none;
      };

      let { result: clipResult, tierCandidates: candidates } = await searchTier(tierFolders);
      let verdict = judgePass(clipResult, candidates);

      // Broaden on NO ACCEPTED PICK, not just no candidates: the exclusive
      // layer is right for portrait queries, but a scene query ("a sunset
      // over a quiet park") must still reach character + story media when
      // the speaker's outfit folder only holds portraits the LLM rightly
      // rejects — and a tier-1 pick below # media_threshold gets the same
      // second chance in tier 2 (once). Skipped for round-trip failures
      // (matchUnresolved) — those aren't "no match".
      if (
        !verdict.accepted &&
        clipResult.matchUnresolved !== true &&
        resolved &&
        !usedFallback &&
        resolved.fallback !== resolved.primary
      ) {
        usedFallback = true;
        const why = verdict.belowThreshold
          ? `Tier-1 pick for "${sourceStr}" is below media_threshold ${mediaThreshold}`
          : `No match in tier 1 for "${sourceStr}"`;
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'media',
          severity: 'safe',
          source: 'media_folder',
          message: `${why} — broadening to ${resolved.fallback.map(f => f.split('/').pop()).join(' + ')}`,
          details: { mediaFrom, speaker: ctx.getCurrentTags().speaker, folders: resolved.fallback, belowThreshold: verdict.belowThreshold }
        });
        ({ result: clipResult, tierCandidates: candidates } = await searchTier(resolved.fallback));
        verdict = judgePass(clipResult, candidates);
      }

      if (candidates.length === 0) {
        console.log('[Media] No local candidates after filtering for:', sourceStr);
      }

      // Build candidates string for Ink variable
      if (clipResult.candidates && clipResult.candidates.length > 0) {
        matchedCandidates = clipResult.candidates
          .slice(0, 5)
          .map((c: { filename: string; similarity: number }) => `${c.filename}(${c.similarity.toFixed(2)})`)
          .join(", ");
      }
      matchedReasoning = clipResult.reasoning;
      matchedSource = clipResult.source;
      matchedScoreSource = clipResult.confidenceSource;
      keepCurrentOnMiss = clipResult.matchUnresolved === true;

      // Ordered valid candidates → playlist seed (resolve by path — unique even
      // when outfit subfolders reuse a basename)
      validList = applyTypeFilter(
        (clipResult.validCandidates ?? [])
          .map((c) => mediaService.findByPath(c.path))
          .filter((m): m is StoryMedia => m !== null)
      );

      if (verdict.dropReason) {
        matchedReasoning = verdict.dropReason;
        console.warn('[Media]', matchedReasoning);
      }

      const pick = verdict.accepted;
      if (pick) {
        matchedPath = mediaService.getDisplayUrl(pick.path);
        matchedFilename = pick.filename;
        matchedScore = clipResult.selectionConfidence;
        matchedDescription = clipResult.description ?? "";
        matchedMediaType = pick.mediaType;
        resolvedItem = pick.item;
        const via = pick.viaPath ? `${clipResult.source} path fallback` : clipResult.source;
        console.log(`[Media] ${via} selected:`, pick.path, 'confidence:', clipResult.confidence, 'reasoning:', clipResult.reasoning);

        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'media',
          severity: 'safe',
          source: 'media_planner',
          message: `Selected "${pick.filename}" for "${sourceStr}" via ${via} (${clipResult.confidence.toFixed(2)})${usedFallback ? ' — tier 2' : ''}`,
          details: { query: sourceStr, result: clipResult, tier: usedFallback ? 2 : 1 }
        });
      }

      // A typed request that found nothing of its kind says so — the screen
      // goes to the placeholder, never to media of the other kind.
      if (!matchedPath && mediaKind && !keepCurrentOnMiss) {
        const inScope = candidates.length;
        const belowThreshold =
          clipResult.path !== null && mediaThreshold !== undefined && clipResult.confidence < mediaThreshold;
        if (belowThreshold) {
          matchedReasoning = `Best ${kindLabel} "${clipResult.filename}" scored ${clipResult.confidence.toFixed(3)}, below media_threshold ${mediaThreshold}.`;
        }
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: 'media',
          severity: 'warning',
          source: 'media_type',
          message:
            `# media_type: ${mediaType} — no ${kindLabel} shown for "${sourceStr}": ` +
            (inScope === 0
              ? `no ${kindLabel}s in the search scope`
              : `${matchedReasoning || `no ${kindLabel} matched`}`) +
            ` (${inScope} ${kindLabel}${inScope === 1 ? '' : 's'} in scope).`,
          details: { query: sourceStr, mediaType, mediaFrom, inScope, reasoning: matchedReasoning, threshold: mediaThreshold ?? null },
        });
      }
    }

    if (!matchedPath) {
      if (keepCurrentOnMiss) {
        // The LLM picked something — we just couldn't map its label back to a
        // file. Clearing to black would punish the viewer for a plumbing
        // failure; keep whatever is on screen (the planner already logged the
        // round-trip warning).
        console.warn('[Media] LLM label round-trip failed for:', sourceStr, '— keeping current media');
        setMediaResultVariables(
          "",
          "",
          0,
          "",
          matchedCandidates,
          matchedReasoning,
          matchedSource,
          matchedScoreSource,
        );
        return;
      }
      if (ctx.getPersistentMedia() && !hasExtension) {
        // Persistent mode (# media_persistent: true) is the author's "keep a
        // picture up" switch: a search that finds nothing leaves whatever is
        // on screen alone rather than dropping to the placeholder. A named
        // file that is missing still falls through to the failure notice.
        console.log('[Media] No match found for:', sourceStr, '— persistent mode, keeping current media');
        setMediaResultVariables("", "", 0, "", matchedCandidates, matchedReasoning, matchedSource, matchedScoreSource);
        return;
      }
      console.log('[Media] No match found for:', sourceStr);
      // Clear current media so stale images don't persist
      ctx.setCurrentImage(null);
      ctx.setCurrentVideo(null);
      ctx.setCurrentEffect(null);
      ctx.setCurrentFit('contain');
      ctx.setMediaNaturalW(null);
      ctx.setMediaNaturalH(null);
      // A named file that isn't in the library is an authoring error the
      // player should see; a semantic miss stays the quiet placeholder.
      showMediaFailure(hasExtension ? notFoundFailure(sourceStr) : null, { query: sourceStr });
      setMediaResultVariables(
        "",
        "",
        0,
        "",
        matchedCandidates,
        matchedReasoning,
        matchedSource,
        matchedScoreSource,
      );
      setMediaPlaylist([]);
      return;
    }

    // Apply transition
    if (mediaTransition && mediaTransition !== "none" && ctx.getCurrentImage()) {
      ctx.setPreviousImage(ctx.getCurrentImage());
      ctx.setCurrentTransition(mediaTransition);
    }

    // Apply effect — a list of presets, each with an optional strength
    // (`grayscale blur(1px)`); grammar in $lib/mediaEffects. Anything the
    // grammar drops is reported, never silently swallowed.
    const effects = parseMediaEffects(mediaEffect);
    ctx.setCurrentEffect(effects.filter);
    const dropped = [...effects.unknown, ...effects.badStrength, ...effects.malformed];
    if (dropped.length) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'media',
        severity: 'warning',
        source: 'media_layer',
        message: `# media_effect: ${mediaEffect} — ignored ${dropped.join(", ")} (known effects: ${MEDIA_EFFECT_NAMES.join(", ")}; strength form: blur(1px), sepia(0.5), contrast(120%))`,
        details: { value: mediaEffect, applied: effects.filter, dropped },
      });
    }

    // Apply fit mode (default: contain)
    if (mediaFit === 'cover' || mediaFit === 'contain') {
      ctx.setCurrentFit(mediaFit);
    }

    // Apply the persistence mode toggle when the tag rode along this fire.
    // (The standalone form is handled in the unified pipeline; both set the
    // same flag, so a tag consumed here before the pipeline sees it still
    // takes effect.)
    if (mediaPersistent !== undefined) {
      ctx.setPersistentMedia(mediaPersistent);
    }

    // Set image or video
    ctx.setMediaFailure(null);
    if (isVideo || matchedMediaType === "Video") {
      const sameSrc = ctx.getCurrentVideo() === matchedPath;
      ctx.setCurrentImage(null);
      ctx.setCurrentVideo(matchedPath);
      // Video segment controls
      const videoStartTime = mediaStart ? parseTimeString(mediaStart) : null;
      ctx.setVideoStartTime(videoStartTime);
      ctx.setVideoEndTime(mediaEnd ? parseTimeString(mediaEnd) : null);
      ctx.setVideoLoopCount(0);
      if (mediaLoop === "true") {
        ctx.setVideoLoopMode(true);
      } else if (mediaLoop) {
        const n = parseInt(mediaLoop, 10);
        ctx.setVideoLoopMode(isNaN(n) ? false : n);
      } else {
        ctx.setVideoLoopMode(false);
      }
      // If same video URL, loadedmetadata won't fire again —
      // explicitly seek and restart playback
      const videoElement = ctx.getVideoElement();
      if (sameSrc && videoElement) {
        videoElement.currentTime = videoStartTime ?? 0;
        videoElement.play();
      }
    } else {
      ctx.setCurrentVideo(null);
      ctx.setCurrentImage(matchedPath);
      ctx.setVideoStartTime(null);
      ctx.setVideoEndTime(null);
      ctx.setVideoLoopMode(false);
    }

    // Preload likely-next images in the background (both front doors benefit).
    if (!hasExtension) {
      mediaService.preloadLikely(sourceStr).catch(() => {});
    }

    setMediaResultVariables(
      matchedPath,
      matchedFilename,
      matchedScore,
      matchedDescription,
      matchedCandidates,
      matchedReasoning,
      matchedSource,
      matchedScoreSource,
    );

    // Seed the playlist from this resolution. A semantic search contributes its
    // ordered valid hits; an explicit file makes a 1-item list. The displayed
    // item is index 0, so a later media_next() advances to the second hit.
    if (validList.length > 0) {
      setMediaPlaylist(validList);
      if (perLine) warmReactionCaptions(sourceStr, validList);
    } else if (resolvedItem) {
      setMediaPlaylist([resolvedItem]);
    } else {
      setMediaPlaylist([]);
    }
  }

  /** Clear all non-persistent media state (called on scene/knot change) */
  function clearMediaState() {
    // A new knot may legitimately reuse the same `# media:` value, so allow the
    // sticky tag to reload after a knot change even if the value is unchanged.
    ctx.setLastLoadedStickyMedia(null);
    if (ctx.getPersistentMedia()) return;
    ctx.setCurrentImage(null);
    ctx.setCurrentVideo(null);
    ctx.setMediaFailure(null);
    ctx.setCurrentEffect(null);
    ctx.setCurrentFit('contain');
    ctx.setCurrentTransition(null);
    ctx.setPreviousImage(null);
    ctx.setMediaNaturalW(null);
    ctx.setMediaNaturalH(null);
    ctx.setVideoStartTime(null);
    ctx.setVideoEndTime(null);
    ctx.setVideoLoopMode(false);
    // Media is gone (non-persistent scene/knot change) — clear its result vars
    // so a stale last_media_description can't leak into the next beat's prompt.
    resetMediaResultVariables();
    setMediaPlaylist([]);
  }

  /** The ~ clear_media() EXTERNAL's immediate clear. Deliberately DIVERGES
   *  from clearMediaState (preserved bit-for-bit from the pre-split inline
   *  ctx literal): it ignores persistentMedia, and keeps the sticky-media
   *  latch, the fit mode, and the naturals. */
  function clearNow(): void {
    ctx.setCurrentImage(null);
    ctx.setCurrentVideo(null);
    ctx.setMediaFailure(null);
    ctx.setCurrentEffect(null);
    ctx.setCurrentTransition(null);
    ctx.setPreviousImage(null);
    ctx.setVideoStartTime(null);
    ctx.setVideoEndTime(null);
    ctx.setVideoLoopMode(false);
    // Media is gone — drop its appearance/result vars so the next
    // beat's prompt doesn't describe an image no longer on screen.
    resetMediaResultVariables();
    setMediaPlaylist([]);
  }

  function handleVideoLoadedMetadata(event: Event) {
    const video = event.target as HTMLVideoElement;
    const videoStartTime = ctx.getVideoStartTime();
    if (videoStartTime !== null) {
      video.currentTime = videoStartTime;
    }
    // A container the web view can open but whose video track it can't
    // decode (e.g. HEVC on a system without the codec) reports 0×0 and would
    // otherwise sit black — or play audio only — with no error event.
    if (video.videoWidth === 0) {
      const src = video.currentSrc || video.src;
      ctx.setCurrentVideo(null);
      showMediaFailure(
        decodeFailure(src, "video", { noVideoTrack: true, userAgent: navigator.userAgent }),
        { path: mediaFilePath(src) },
      );
      return;
    }
    // Natural size for the P3 placement machine.
    ctx.setMediaNaturalW(video.videoWidth || null);
    ctx.setMediaNaturalH(video.videoHeight || null);
    ctx.refreshBackdrops();
  }

  // Segment loop: fires while a media_end is set. Rewind to start when we reach
  // the segment end, until the loop count is exhausted.
  function handleVideoTimeUpdate(event: Event) {
    const video = event.target as HTMLVideoElement;
    const videoEndTime = ctx.getVideoEndTime();
    if (videoEndTime !== null && video.currentTime >= videoEndTime) {
      if (shouldLoopVideo(ctx.getVideoLoopMode(), ctx.getVideoLoopCount())) {
        video.currentTime = ctx.getVideoStartTime() ?? 0;
        ctx.setVideoLoopCount(ctx.getVideoLoopCount() + 1);
      } else {
        video.pause();
      }
    }
  }

  // Whole-file loop: with no media_end, native <video loop> only covers the
  // infinite case, so a counted loop (# media_loop: N) is driven here off the
  // natural `ended` event. With an end time the segment handler above owns
  // looping, so this is a no-op.
  function handleVideoEnded(event: Event) {
    const video = event.target as HTMLVideoElement;
    if (ctx.getVideoEndTime() === null && shouldLoopVideo(ctx.getVideoLoopMode(), ctx.getVideoLoopCount())) {
      ctx.setVideoLoopCount(ctx.getVideoLoopCount() + 1);
      video.currentTime = ctx.getVideoStartTime() ?? 0;
      void video.play();
    }
  }

  function handleTransitionEnd() {
    ctx.setPreviousImage(null);
    ctx.setCurrentTransition(null);
    ctx.refreshBackdrops();
  }

  /**
   * The web view couldn't load/decode the <img> or <video> (its `error`
   * event): replace it with the in-place "Can't decode <file>" notice. With
   * no media on screen the placement machine falls back to overlay.
   */
  function handleMediaError(event: Event) {
    const el = event.target as HTMLImageElement | HTMLVideoElement;
    const src = el.currentSrc || el.getAttribute("src") || "";
    if (el.tagName === "VIDEO") {
      const error = (el as HTMLVideoElement).error;
      ctx.setCurrentVideo(null);
      showMediaFailure(
        decodeFailure(src, "video", { error, userAgent: navigator.userAgent }),
        { path: mediaFilePath(src), code: error?.code ?? null },
      );
    } else {
      ctx.setCurrentImage(null);
      showMediaFailure(decodeFailure(src, "image"), { path: mediaFilePath(src) });
    }
  }

  // === MEDIA-AWARE TEXT-BOX PLACEMENT (P3) ===
  // Capture the incoming image's natural size (the transition-out <img> is
  // deliberately NOT wired — placement follows the media we're moving TO).
  function handleImageLoad(event: Event) {
    const img = event.target as HTMLImageElement;
    if (img.naturalWidth === 0) {
      // "Loaded" but nothing to draw (a sizeless vector, a broken variant).
      ctx.setCurrentImage(null);
      showMediaFailure(decodeFailure(img.currentSrc || img.src, "image"), {
        path: mediaFilePath(img.currentSrc || img.src),
      });
      return;
    }
    ctx.setMediaNaturalW(img.naturalWidth || null);
    ctx.setMediaNaturalH(img.naturalHeight || null);
    // The picture under the glass changed — on EVERY path (sticky # media:,
    // media_next/random, # shot:, # media_per_line:, transitions): the
    // frosted panes must show the new one, not a cached snapshot.
    ctx.refreshBackdrops();
  }

  function updateTextPlacement() {
    const playerEl = ctx.getPlayerEl();
    const textPlacement = ctx.getTextPlacement();
    const next = resolveTextPlacement({
      containerW: playerEl?.clientWidth ?? 0,
      containerH: playerEl?.clientHeight ?? 0,
      mediaW: ctx.getMediaNaturalW(),
      mediaH: ctx.getMediaNaturalH(),
      fit: ctx.getCurrentFit(),
      current: textPlacement,
      pin: ctx.getPlacementPin(),
    });
    // Guarded writes — resize bursts mostly resolve to the same placement and
    // shouldn't churn re-renders.
    const placementChanged = next.placement !== textPlacement;
    if (placementChanged) ctx.setTextPlacement(next.placement);
    if (next.sideColumnPx !== ctx.getSideColumnPx()) ctx.setSideColumnPx(next.sideColumnPx);
    if (next.letterboxBandPx !== ctx.getLetterboxBandPx()) ctx.setLetterboxBandPx(next.letterboxBandPx);
    // The placement class changes the text-layer's geometry. Measure capacity
    // once more after Svelte applies that class rather than trusting the old
    // overlay/side DOM dimensions from this frame.
    if (placementChanged) schedulePlacementUpdate();
  }

  // rAF debounce: ResizeObserver fires per-frame during the transparency
  // pane's 0.2s width transition and on live window resize; coalesce to one
  // recompute per frame. Also the loop-safety seam: the hysteresis read of
  // textPlacement happens inside the rAF callback, OUTSIDE any $effect's
  // tracked scope, so writing it can't retrigger the placement effects in
  // the component.
  function schedulePlacementUpdate() {
    if (placementRaf) return;
    placementRaf = requestAnimationFrame(() => {
      placementRaf = 0;
      updateTextPlacement();
      ctx.reconcileTextCapacityAfterResize();
    });
  }

  /** ResizeObserver-effect cleanup seam: cancel a pending placement frame. */
  function cancelPlacementRaf(): void {
    if (placementRaf) {
      cancelAnimationFrame(placementRaf);
      placementRaf = 0;
    }
  }

  /**
   * `# media_per_line:` warm-up: embed the pool's caption texts now (the same
   * strings selectShotByEmbedding will rank — embed_rank caches per text) so
   * the first reaction pick isn't N × ~100 ms late. Fire-and-forget; a failure
   * only means the first pick pays the embeds itself.
   */
  function warmReactionCaptions(query: string, items: StoryMedia[]): void {
    const texts = items
      .filter((i) => i.media_type === "Image")
      .map((i) => shotCandidateText({ path: i.path, filename: i.filename, caption: descriptionCache.get(i.path) ?? "" }));
    if (texts.length === 0) return;
    embedRank(query, texts).catch(() => {});
  }

  /**
   * `# media_per_line:` (1.16): a character's line landed — re-pick the image
   * from their reaction. Query = the reply's expression + private thought (the
   * spoken line when it carried neither). Pool = this knot's live `# media:`
   * search playlist when there is one; else resolveShot's folder scope (worn
   * outfit layer, else character folder). Fire-and-forget behind the pipeline
   * epoch, exactly like the deferred bare `# shot:`. No-op unless the knot
   * carries `# media_per_line: true`.
   */
  function reactToLine(
    speaker: string | undefined,
    line: string,
    meta: { expression?: string; internal?: string },
    epoch: number
  ): void {
    if (ctx.getCurrentTags().media_per_line !== "true") return;
    const query =
      [meta.expression?.trim(), meta.internal?.trim()].filter((s): s is string => !!s).join(" — ") ||
      line.trim();
    if (!query) return;
    const playlist = ctx.getMediaPlaylist().filter((m) => m.media_type === "Image");
    const pool = !mediaPlaylistIsFolderDefault && playlist.length > 0 ? playlist : undefined;
    resolveShot(query, speaker, epoch, { pool, source: "media_per_line" }).catch((e) => {
      console.warn("[media_per_line] pick failed:", e);
    });
  }

  /**
   * Resolve a # shot: — pick the best image from the target character's active
   * outfit-layer folder (falling back to the character folder) by matching
   * per-image captions against `query` (local embeddings; the slot-1 LLM ranker
   * when those are unavailable), then display it as a one-shot swap (sticky
   * # media: state and the playlist stay untouched). There is no minimum
   * score: the closest image is shown however weak the match. The current
   * image stays only when the pool is empty or the pick fails.
   *
   * `epoch`: optional pipeline-epoch guard for deferred (mode C) resolutions —
   * if the pipeline moved on while the selector ran, the stale pick is dropped
   * instead of clobbering the new beat's media.
   *
   * `options.pool` (`# media_per_line:`): rank inside that playlist instead of
   * the folder scope; `options.source` names the asking tag in the log.
   */
  async function resolveShot(
    query: string,
    speaker: string | undefined,
    epoch?: number,
    options: ShotResolveOptions = {}
  ): Promise<void> {
    const mediaService = ctx.getMediaServiceInstance();
    const target = ctx.resolveOutfitSlot(undefined, speaker);
    const slotName = target?.slotName ?? speaker;
    const norm = (p: string) => p.replace(/\\/g, "/");
    const source = options.source ?? "shot";
    const label = source === "shot" ? "# shot:" : "# media_per_line:";

    let pool: StoryMedia[];
    let poolSource: "playlist" | "folder";
    /** Folders the CLIP pre-filter searches: the scope folder, or the playlist items' own. */
    let scopeFolders: string[];
    let folder: string | null = null;
    if (options.pool && options.pool.length > 0) {
      pool = options.pool;
      poolSource = "playlist";
      scopeFolders = [...new Set(pool.map((m) => norm(m.path).replace(/\/[^/]*$/, "")))];
    } else {
      // Scope: active outfit-layer folder, else the character's root folder.
      const outfitFolder = slotName ? ctx.getActiveOutfitFolderForSlot(slotName) : null;
      const char = ctx.getCharacterForSpeaker(slotName);
      const charFolder = char ? norm(char.path) : null;
      folder = outfitFolder ? norm(outfitFolder) : charFolder;
      if (!folder) {
        addLogEntry({
          timestamp: new Date().toISOString(),
          category: "ink",
          severity: "warning",
          source,
          message: `${label} ignored — no outfit or character folder to draw from (speaker=${speaker ?? "none"})`,
          details: { query, speaker: speaker ?? null },
        });
        return;
      }
      pool = mediaService.getImages().filter((img) => pathInAllowedFolders(img.path, [folder!]));
      poolSource = "folder";
      scopeFolders = [folder];
    }

    // The ranker text-embeds one caption per candidate, so a 10k-image
    // outfit folder would take minutes. When CLIP is loaded, let it narrow
    // the pool to the SHOT_CLIP_POOL closest images inside the folder first
    // (one scoped vector search, milliseconds); without CLIP, cap the pool
    // so the worst case stays bounded.
    let ranked: StoryMedia[] = pool;
    let narrowedBy: "clip" | "cap" | null = null;
    if (pool.length > SHOT_CLIP_POOL) {
      let clipLoaded = false;
      try {
        clipLoaded = (await getClipStatus()).loaded;
      } catch {
        clipLoaded = false;
      }
      if (clipLoaded) {
        try {
          const hits = await searchMedia(query, undefined, SHOT_CLIP_POOL, scopeFolders);
          const byPath = new Map(pool.map((img) => [norm(img.path), img]));
          const picked = hits.map((h) => byPath.get(norm(h.path))).filter((m): m is StoryMedia => !!m);
          if (picked.length > 0) {
            ranked = picked;
            narrowedBy = "clip";
          }
        } catch (e) {
          console.warn("[Shot] CLIP pre-filter failed, ranking the capped pool:", e);
        }
      }
      if (narrowedBy === null) {
        ranked = pool.slice(0, SHOT_POOL_CAP_WITHOUT_CLIP);
        narrowedBy = "cap";
      }
    }
    // Lazy descriptions: read the captions of the (≤ 20 with CLIP, ≤ 200
    // without) ranked candidates now — never the whole folder.
    const unread = ranked.filter((img) => !descriptionCache.has(img.path) && img.description_path);
    if (unread.length > 0) rememberDescriptions(await readDescriptionMap(unread.map((img) => img.path)));
    const candidates: ShotCandidate[] = ranked.map((img) => ({
      path: img.path,
      filename: img.filename,
      caption: descriptionCache.get(img.path) ?? "",
    }));

    // Backend: local embedding match first (near-instant, no LLM slot); the
    // slot-1 LLM ranker is the graceful-degradation path when the embedding
    // model is unavailable (design principle 4).
    let result: ShotResult;
    try {
      result = await selectShotByEmbedding(query, candidates);
    } catch (e) {
      console.warn("[Shot] embedding backend unavailable, using LLM ranker:", e);
      result = await selectShot(query, candidates);
    }

    // Deferred resolution raced a pipeline change — drop the stale pick.
    if (epoch !== undefined && epoch !== ctx.getPipelineEpoch()) return;

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "ink",
      severity: result.path ? "safe" : "warning",
      source,
      message: result.path
        ? `${label} "${query.slice(0, 60)}" → ${candidates[result.index]?.filename}`
        : `${label} kept current image — ${result.reasoning}`,
      details: { query, folder, poolSource, poolSize: pool.length, rankedPool: candidates.length, narrowedBy, ...result },
    });

    if (!result.path) return;
    const item = ranked.find((img) => img.path === result.path);
    if (item) displayMediaItem(item);
  }

  /**
   * Build the local media library used for filename lookups and metadata reads.
   * This must include both story media and resolved character image folders so
   * speaker-aware media routing can resolve CLIP matches back to real files.
   * (SPLIT-P8e: moved from the component — it is mediaService initialization.)
   */
  function rebuildMediaLibrary(): void {
    const story = ctx.getStory();
    if (!story) return;

    const merged = new Map<string, StoryMedia>();

    const addMedia = (items: StoryMedia[]) => {
      for (const item of items) {
        merged.set(item.path, item);
      }
    };

    const characterToMedia = (char: Character | null): StoryMedia[] => {
      if (!char) return [];
      return char.images.map((image) => ({
        filename: image.filename,
        path: image.path,
        description_path: image.description_path,
        media_type: "Image",
      }));
    };

    addMedia(story.media);

    for (const slot of Object.values(ctx.getCharacterSlots().slots)) {
      addMedia(characterToMedia(slot?.definition ?? null));
    }

    addMedia(characterToMedia(ctx.getCharacter()));

    const allMedia = Array.from(merged.values());
    const mediaService = ctx.getMediaServiceInstance();
    mediaService.initialize(story.path, allMedia);

    if (allMedia.length > 0 && allMedia.length < 20) {
      mediaService.preloadAll().catch(() => {});
    }
  }

  return {
    resetMediaResultVariables,
    rebuildMediaLibrary,
    setMediaPlaylist,
    displayMediaItem,
    ensureMediaPlaylist,
    cycleMedia,
    randomMedia,
    resolveAndApplyMedia,
    clearMediaState,
    clearNow,
    handleVideoLoadedMetadata,
    handleVideoTimeUpdate,
    handleVideoEnded,
    handleTransitionEnd,
    handleMediaError,
    handleImageLoad,
    schedulePlacementUpdate,
    cancelPlacementRaf,
    resolveShot,
    reactToLine,
  };
}

export type MediaController = ReturnType<typeof createMediaController>;
