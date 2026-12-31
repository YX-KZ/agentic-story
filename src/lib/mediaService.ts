/**
 * Media Service
 *
 * Handles image matching, loading, and preloading for stories.
 * Uses sidecar .txt descriptions for semantic matching.
 */

import { convertFileSrc } from "@tauri-apps/api/core";
import type { StoryMedia } from "$lib/bridge";

export interface MediaMatch {
  media: StoryMedia;
  score: number;
  path: string; // Converted path for display
}

// Extension lists live in the dependency-free mediaFormats module (headless
// consumers import them without pulling Tauri); re-exported here so existing
// call sites keep working.
import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from "./mediaFormats";
export { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from "./mediaFormats";

const MEDIA_EXTENSION_RE = new RegExp(
  `\\.(${[...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS].join("|")})$`,
  "i"
);
const VIDEO_EXTENSION_RE = new RegExp(`\\.(${VIDEO_EXTENSIONS.join("|")})$`, "i");

/** True when the string ends in a known image or video extension. */
export function hasMediaExtension(source: string): boolean {
  return MEDIA_EXTENSION_RE.test(source);
}

/** True when the string ends in a known video extension. */
export function hasVideoExtension(source: string): boolean {
  return VIDEO_EXTENSION_RE.test(source);
}

/**
 * Normalize path separators so prefix/substring matching works cross-OS.
 * Story/character/outfit roots and indexed media paths both come from the Rust
 * backend, but a story-relative folder we join ourselves may differ in slashes.
 */
export function normalizeMediaPath(p: string): string {
  return p.replace(/\\/g, "/");
}

/**
 * True if `path` is the folder itself or lives beneath it. Cross-OS (normalizes
 * separators) with a trailing-slash boundary so a restriction to `ladder/1`
 * does NOT leak files from the sibling `ladder/10`. Folder roots from the Rust
 * backend carry no trailing slash, so we strip any before appending our own.
 */
export function isPathUnderFolder(path: string, folder: string): boolean {
  const p = normalizeMediaPath(path);
  const f = normalizeMediaPath(folder).replace(/\/+$/, "");
  return p === f || p.startsWith(f + "/");
}

/**
 * The story-owned cast folder (`<story>/characters`). Story media is the whole
 * story folder EXCEPT this subtree — a cast member's files are character media,
 * reachable only as that character. Mirror of
 * `STORY_CAST_FOLDER` in `src-tauri/src/fs/walk.rs`.
 */
export function storyCastFolder(storyPath: string): string {
  return `${normalizeMediaPath(storyPath).replace(/\/+$/, "")}/characters`;
}

/** True if `path` lies inside the story's `characters/` cast folder (case-insensitive on that one segment). */
export function isStoryCastPath(path: string, storyPath: string): boolean {
  const cast = storyCastFolder(storyPath);
  const p = normalizeMediaPath(path);
  return p.length > cast.length + 1 && p.slice(0, cast.length + 1).toLowerCase() === `${cast}/`.toLowerCase();
}

/**
 * True if the scope folder `folder` admits `path`: the path is under the
 * folder, and — when `storyPath` is given — a story-owned cast file is only
 * admitted by a folder INSIDE that cast (its character root, or an outfit in
 * it). So the story root (story media, `media_from: story`) never reaches a
 * cast member's images, while the cast member's own character scope does.
 * Mirrors the Rust search (`MediaIndex::prefix_for`: a prefix above an index
 * root does not pull that index in; the story index skips `characters/`).
 */
export function folderAdmitsPath(path: string, folder: string, storyPath?: string | null): boolean {
  if (!isPathUnderFolder(path, folder)) return false;
  if (!storyPath || !isStoryCastPath(path, storyPath)) return true;
  return isStoryCastPath(folder, storyPath);
}

/**
 * True if `path` is admitted by any of the given scope folders (see
 * folderAdmitsPath). Pass `storyPath` whenever the folders can include the
 * story root, so the story-owned cast stays out of story scope.
 */
export function pathInAllowedFolders(path: string, folders: string[], storyPath?: string | null): boolean {
  return folders.some((f) => folderAdmitsPath(path, f, storyPath));
}

const RESERVED_THUMBNAIL_RE = new RegExp(
  `(^|/)thumbnail\\.(${IMAGE_EXTENSIONS.join("|")})$`,
  "i"
);

/**
 * True if `path` is a reserved menu-thumbnail file: a basename of exactly
 * `thumbnail.<image ext>` (any case). These are authored squares for the
 * selection-list overlay (outfit menus, future character select) and are
 * excluded from scene-media selection — they never appear in playlists, CLIP
 * candidate pools, or `# media:` results. Cross-OS on separators.
 */
export function isReservedThumbnail(path: string): boolean {
  return RESERVED_THUMBNAIL_RE.test(normalizeMediaPath(path));
}

/**
 * Two-tier media search scope. `primary` is the first search pass; `fallback`
 * is the broader second pass used when the primary holds no indexed images OR
 * produces no accepted match. Flat scopes (nothing to broaden to) return the
 * SAME array for both tiers — callers detect "no second tier" by reference
 * equality (`fallback !== primary`), never by content comparison.
 */
export interface ScopeTiers {
  primary: string[];
  fallback: string[];
}

/**
 * Normalize a story-relative subfolder from `# media_from:`: cross-OS
 * separators, leading `/` or `./` and trailing `/` stripped — `/forest`,
 * `forest/`, `./forest` all → `forest`. In the media_from grammar a leading
 * slash means story-relative, never filesystem-absolute.
 */
export function normalizeStorySubfolder(raw: string): string {
  return normalizeMediaPath(raw).replace(/^\.?\/+/, "").replace(/\/+$/, "");
}

/**
 * The frozen media search scope matrix —
 * outfit states × `media_from` forms:
 *
 * | kind          | outfit active | primary (pass 1)           | fallback (pass 2)  |
 * |---------------|---------------|----------------------------|--------------------|
 * | `speaker`     | yes           | outfit layer + story media | character + story  |
 * | `speaker`     | no            | character + story          | — (flat)           |
 * | `slot`        | yes           | outfit layer               | whole character    |
 * | `slot`        | no            | whole character            | — (flat)           |
 * | `storyFolder` | any           | that story subfolder       | — (flat)           |
 * | `story`/`none`| any           | story media                | — (flat)           |
 *
 * "Story media" is the story root folder — the whole story minus its
 * `characters/` cast (2026-10-11); callers filter with
 * `pathInAllowedFolders(path, folders, storyPath)` so the cast stays out.
 * A story subfolder is literal from the story root (`media/nature` names
 * `<story>/media/nature`; `media/` is not implied).
 *
 * "Active outfit" includes the YAML `default:` auto-applied at story start —
 * it scopes identically to a story-set `# outfit:`. `slot` excludes story
 * media by design: the author explicitly locked the search to that character.
 * Pure — callers resolve slot names / speakers to folder paths first
 * (an unresolvable speaker gives a null charPath). Returns null when
 * nothing is resolvable → the caller searches all folders.
 */
export function buildScopeTiers(input: {
  kind: "slot" | "speaker" | "storyFolder" | "story" | "none";
  /** Active outfit-layer folder, if the character has one applied. */
  outfitFolder?: string | null;
  /** Character root folder; null for inline characters. */
  charPath?: string | null;
  storyPath?: string | null;
  /** Story-relative subfolder for kind "storyFolder" (raw; normalized here). */
  storySubfolder?: string | null;
}): ScopeTiers | null {
  // Same array in both tiers = flat scope (see ScopeTiers reference contract).
  const flat = (folders: string[]): ScopeTiers => ({ primary: folders, fallback: folders });
  const { kind, outfitFolder, charPath, storyPath, storySubfolder } = input;

  switch (kind) {
    case "story":
    case "none":
      return storyPath ? flat([storyPath]) : null;

    case "storyFolder": {
      if (!storyPath) return null;
      const rel = normalizeStorySubfolder(storySubfolder ?? "");
      if (!rel) return null;
      return flat([`${normalizeMediaPath(storyPath).replace(/\/+$/, "")}/${rel}`]);
    }

    case "slot": {
      // Author locked the search to a character — story media stays out.
      if (!charPath) return null;
      return outfitFolder
        ? { primary: [outfitFolder], fallback: [charPath] }
        : flat([charPath]);
    }

    case "speaker": {
      const broad: string[] = [];
      if (charPath) broad.push(charPath);
      if (storyPath) broad.push(storyPath);
      if (!outfitFolder) return broad.length > 0 ? flat(broad) : null;
      // Outfit layer + story media in pass 1: scenery matches immediately;
      // the OTHER outfit folders (and character root images) wait for pass 2.
      const primary = storyPath ? [outfitFolder, storyPath] : [outfitFolder];
      // Without a character folder there is nothing broader than pass 1.
      return charPath ? { primary, fallback: broad } : flat(primary);
    }
  }
}

/**
 * What an explicit-file lookup (`# media: front.png`, `# media: workout/01.jpg`)
 * resolves against: the SAME scope tiers the description search uses for this
 * speaker/outfit/`media_from` (from `buildScopeTiers` — one ladder, not a
 * second one), plus the folders that rank duplicate hits.
 */
export interface ExplicitFileScope {
  /** Scope tiers for this request; null = every loaded folder (unresolved `media_from`). */
  tiers: ScopeTiers | null;
  storyPath: string | null;
  /**
   * Root of the character the request is scoped to — the `# speaker:` slot's
   * character, or the `# media_from: <slot>` character. Null when the request
   * is not character-scoped (`media_from: story`, a story folder, no speaker,
   * inline character).
   */
  charPath: string | null;
  /** That character's active outfit-layer folder, when one is worn. */
  outfitFolder: string | null;
  /** Roots of the OTHER loaded characters — least specific on a duplicate. */
  otherCharPaths: string[];
}

export interface ExplicitFileResolution {
  item: StoryMedia | null;
  /** `name` = bare filename (scope ladder); `path` = source with a "/". */
  form: "name" | "path";
  /**
   * Which rung resolved it. Bare name: 1 / 2 = scope tier, 3 = every loaded
   * folder (outside scope). Path: 1 = `<story>/X`, 2 = `<character>/X`.
   * Null when not found.
   */
  tier: 1 | 2 | 3 | null;
  /** Folders of the resolving rung (null = every loaded folder). */
  folders: string[] | null;
  /** A bare name found only outside the scope (tier 3) — shown, but warned. */
  outsideScope: boolean;
  /** 2+ hits in the resolving tier, in tie-break order (winner first); else []. */
  duplicates: StoryMedia[];
  /** What was checked, in order (full paths for the path form; tier folder lists for a bare name). */
  searched: string[];
}

/** True when an explicit media source is a path (has a "/" or "\\"), not a bare filename. */
export function isExplicitMediaPath(source: string): boolean {
  return normalizeMediaPath(source).includes("/");
}

/** Path segment count, cross-OS — "shallowest path" in the duplicate tie-break. */
function pathDepth(path: string): number {
  return normalizeMediaPath(path).split("/").filter((s) => s.length > 0).length;
}

/**
 * Folder specificity of a hit (lower = more specific): active outfit layer ›
 * rest of the scoped character › story media › another loaded character ›
 * anything else. Another character's folder is checked BEFORE story media
 * because a story-owned cast lives under the story root.
 */
function explicitFileSpecificity(path: string, scope: ExplicitFileScope): number {
  if (scope.outfitFolder && isPathUnderFolder(path, scope.outfitFolder)) return 0;
  if (scope.charPath && isPathUnderFolder(path, scope.charPath)) return 1;
  if (scope.otherCharPaths.some((c) => isPathUnderFolder(path, c))) return 3;
  if (scope.storyPath && isPathUnderFolder(path, scope.storyPath)) return 2;
  return 4;
}

/**
 * Order same-tier hits for a bare filename: exact-case match first → more
 * specific folder → shallowest path → A–Z by full path (deterministic, not
 * locale-dependent). Winner first.
 */
export function rankExplicitFileHits(
  name: string,
  hits: StoryMedia[],
  scope: ExplicitFileScope
): StoryMedia[] {
  const key = (m: StoryMedia) => normalizeMediaPath(m.path);
  return [...hits].sort((a, b) => {
    const caseA = a.filename === name ? 0 : 1;
    const caseB = b.filename === name ? 0 : 1;
    if (caseA !== caseB) return caseA - caseB;
    const specA = explicitFileSpecificity(a.path, scope);
    const specB = explicitFileSpecificity(b.path, scope);
    if (specA !== specB) return specA - specB;
    const depthA = pathDepth(a.path);
    const depthB = pathDepth(b.path);
    if (depthA !== depthB) return depthA - depthB;
    const la = key(a).toLowerCase();
    const lb = key(b).toLowerCase();
    if (la !== lb) return la < lb ? -1 : 1;
    return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
  });
}

/**
 * Resolve an explicit media file (a source WITH an extension) — no image
 * search.
 *
 * - **Path** (has "/"): `<story>/X` exactly — literal from the story root,
 *   no implied `media/` (2026-10-11); a path into the story's `characters/`
 *   cast is not story media and skips this step — then `<scoped character>/X`
 *   exactly (skipped when `charPath` is null). Leading "./" and "/" and
 *   separators are normalized. No suffix/endsWith fallback anywhere.
 * - **Bare name**: the scope ladder — tier 1, tier 2 (when distinct), then
 *   tier 3 = every loaded folder (`outsideScope`). First tier holding a
 *   case-insensitive basename match wins; 2+ hits in that tier are ordered
 *   by `rankExplicitFileHits`.
 */
export function resolveExplicitMediaFile(
  source: string,
  library: StoryMedia[],
  scope: ExplicitFileScope
): ExplicitFileResolution {
  const miss = (form: "name" | "path", searched: string[]): ExplicitFileResolution => ({
    item: null, form, tier: null, folders: null, outsideScope: false, duplicates: [], searched,
  });
  const trimmed = source.trim();

  if (isExplicitMediaPath(trimmed)) {
    const rel = normalizeMediaPath(trimmed).replace(/^(\.?\/)+/, "");
    if (!rel) return miss("path", []);
    // Step 1 is the story root, literally (`evidence/letter.png` names
    // `<story>/evidence/letter.png`; `media/` is never implied). Step 2 is
    // the scoped character's folder. Both exact.
    const roots: Array<{ tier: 1 | 2; root: string }> = [];
    if (scope.storyPath) roots.push({ tier: 1, root: scope.storyPath });
    if (scope.charPath) roots.push({ tier: 2, root: scope.charPath });
    const searched: string[] = [];
    for (const { tier, root } of roots) {
      const base = normalizeMediaPath(root).replace(/\/+$/, "");
      const target = `${base}/${rel}`;
      // The story-owned cast is character media, not story media: a story
      // path into `characters/` is not resolved by the story step.
      if (tier === 1 && scope.storyPath && isStoryCastPath(target, scope.storyPath)) continue;
      searched.push(target);
      const item = library.find((m) => normalizeMediaPath(m.path) === target);
      if (item) {
        return { item, form: "path", tier, folders: [root], outsideScope: false, duplicates: [], searched };
      }
    }
    return miss("path", searched);
  }

  const lower = trimmed.toLowerCase();
  const matches = library.filter((m) => m.filename.toLowerCase() === lower);
  const ladder: Array<{ tier: 1 | 2 | 3; folders: string[] | null }> = scope.tiers
    ? [
        { tier: 1, folders: scope.tiers.primary },
        ...(scope.tiers.fallback !== scope.tiers.primary
          ? [{ tier: 2 as const, folders: scope.tiers.fallback }]
          : []),
        { tier: 3, folders: null },
      ]
    : [{ tier: 1, folders: null }];
  const searched = ladder.map((r) => (r.folders ? r.folders.join(" + ") : "every loaded folder"));
  for (const { tier, folders } of ladder) {
    const hits = folders ? matches.filter((m) => pathInAllowedFolders(m.path, folders, scope.storyPath)) : matches;
    if (hits.length === 0) continue;
    const ranked = rankExplicitFileHits(trimmed, hits, scope);
    return {
      item: ranked[0],
      form: "name",
      tier,
      folders,
      outsideScope: tier === 3,
      duplicates: ranked.length > 1 ? ranked : [],
      searched,
    };
  }
  return miss("name", searched);
}

/** The two scene-displayable kinds (`StoryMedia.media_type`); audio never is. */
export type VisualMediaKind = "Image" | "Video";

/**
 * `# media_type:` value → the kind it restricts to. `photo` → Image, `video` →
 * Video; `any`, unset, or an unknown value (the lint flags those) → null, no
 * restriction. Case- and whitespace-tolerant.
 */
export function mediaKindForType(type: string | null | undefined): VisualMediaKind | null {
  const t = (type ?? "").trim().toLowerCase();
  if (t === "photo") return "Image";
  if (t === "video") return "Video";
  return null;
}

/**
 * The scene-displayable media of `list`, optionally restricted to one kind.
 * Audio files are never displayable (the story library carries them for
 * `# sfx:`/music lookups), so they are dropped even with no restriction —
 * an audio file shown as an image is a broken frame, not a fallback.
 */
export function filterVisualMedia<T extends { media_type: string }>(
  list: T[],
  kind: VisualMediaKind | null
): T[] {
  return list.filter((m) =>
    kind ? m.media_type === kind : m.media_type === "Image" || m.media_type === "Video"
  );
}

/** The kind a path names by its extension (video extension → Video, else Image). */
export function visualKindOfPath(path: string): VisualMediaKind {
  return hasVideoExtension(path) ? "Video" : "Image";
}

/**
 * Advance a playlist cursor by `delta`, wrapping in both directions
 * (…→ count-1 → 0 → 1 …). Returns 0 for an empty playlist. Pure helper so the
 * media-cycle wraparound is unit-testable independent of the component.
 */
export function nextPlaylistIndex(current: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return ((current + delta) % count + count) % count;
}

/**
 * Pick a random playlist index, avoiding an immediate repeat of `current` when
 * the pool holds 2+ items (so # media_random always visibly changes the image).
 * Returns 0 for an empty or single-item pool. `rng` is injectable so the pick is
 * unit-testable; it must yield a value in [0, 1) like Math.random. The avoid-
 * repeat draw ranges over the `count - 1` indices that are not `current`, then
 * skips past `current` — a uniform pick among the other items, never `current`.
 */
export function randomPlaylistIndex(
  count: number,
  current: number,
  rng: () => number = Math.random,
): number {
  if (count <= 1) return 0;
  const draw = Math.floor(rng() * (count - 1)) % (count - 1);
  return draw < current ? draw : draw + 1;
}

export interface MediaSearchResult {
  found: boolean;
  match: MediaMatch | null;
  alternatives: MediaMatch[];
}

/**
 * Parse a sidecar description into tags and full description.
 *
 * Auto-detects two formats:
 * - Description-first (new): natural language paragraph(s), blank line, then comma-separated tags
 * - Tags-first (legacy): first line is comma-separated tags, rest is description
 *
 * Heuristic: if the first line has 3+ commas and short tokens (avg < 4 words), it's tags-first.
 * Otherwise it's description-first.
 */
function parseDescription(description: string): {
  tags: string[];
  fullDescription: string;
} {
  const trimmed = description.trim();
  if (!trimmed) {
    return { tags: [], fullDescription: "" };
  }

  const lines = trimmed.split("\n");
  const firstLine = lines[0];

  // Detect format: count commas and average words per segment
  const segments = firstLine.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
  const commaCount = segments.length - 1;
  const avgWordsPerSegment =
    segments.length > 0
      ? segments.reduce((sum, s) => sum + s.split(/\s+/).length, 0) / segments.length
      : 0;

  const isTagsFirst = commaCount >= 3 && avgWordsPerSegment < 4;

  if (isTagsFirst) {
    // Legacy: first line = tags, rest = description
    const tags = segments.map((t) => t.toLowerCase());
    const fullDescription = lines.slice(1).join("\n").trim();
    return { tags, fullDescription };
  }

  // Description-first: paragraphs, then optional tags after blank line
  // Find the last block separated by a blank line
  const blankIdx = trimmed.lastIndexOf("\n\n");
  if (blankIdx === -1) {
    // No blank line — entire content is description, no tags
    return { tags: [], fullDescription: trimmed };
  }

  const beforeBlank = trimmed.slice(0, blankIdx).trim();
  const afterBlank = trimmed.slice(blankIdx + 2).trim();

  // Check if the block after the blank line looks like tags
  const potentialTags = afterBlank.split(",").map((t) => t.trim()).filter((t) => t.length > 0);
  const afterAvgWords =
    potentialTags.length > 0
      ? potentialTags.reduce((sum, s) => sum + s.split(/\s+/).length, 0) / potentialTags.length
      : 0;

  if (potentialTags.length >= 3 && afterAvgWords < 4) {
    // Last block is tags
    return {
      tags: potentialTags.map((t) => t.toLowerCase()),
      fullDescription: beforeBlank,
    };
  }

  // No tag block found — entire content is description
  return { tags: [], fullDescription: trimmed };
}

/**
 * Calculate match score between a query and media item
 * Higher score = better match
 *
 * Filename-only since lazy descriptions (2026-10-03): the library no longer
 * carries sidecar text, and this scorer serves the preload / explicit-file
 * paths. Semantic matching is the planner's job (CLIP + the sidecars it reads
 * for its top-k).
 */
export function calculateMatchScore(
  query: string,
  media: StoryMedia
): number {
  const queryLower = query.toLowerCase().trim();
  const queryTerms = queryLower.split(/\s+/);

  let score = 0;

  // Check filename match
  const filenameLower = media.filename.toLowerCase();
  const filenameWithoutExt = filenameLower.replace(/\.[^/.]+$/, "");

  // Exact filename match (without extension)
  if (filenameWithoutExt === queryLower) {
    score += 100;
  }
  // Filename contains query
  else if (filenameWithoutExt.includes(queryLower)) {
    score += 50;
  }
  // Query terms in filename
  else {
    for (const term of queryTerms) {
      if (filenameWithoutExt.includes(term)) {
        score += 20;
      }
    }
  }

  return score;
}

/**
 * MediaService - handles media loading and matching for a story
 */
export class MediaService {
  private media: StoryMedia[] = [];
  /** Full unfiltered index, including reserved thumbnail.* files. */
  private allMedia: StoryMedia[] = [];
  private storyPath: string = "";
  private preloadedImages: Map<string, HTMLImageElement> = new Map();
  private currentImage: string | null = null;

  /**
   * Initialize with story media. Reserved `thumbnail.*` files are split out
   * here — the ONE filter point — so every selection consumer (playlists,
   * CLIP candidates, findImage) excludes them without carrying its own check.
   */
  initialize(storyPath: string, media: StoryMedia[]): void {
    this.storyPath = storyPath;
    this.allMedia = media;
    this.media = media.filter((m) => !isReservedThumbnail(m.path));
    this.preloadedImages.clear();
    this.currentImage = null;
  }

  /**
   * Get all available images (scene-selectable — reserved thumbnail.* files
   * are excluded; use getAllMediaFiles for the raw index).
   */
  getImages(): StoryMedia[] {
    return this.media;
  }

  /**
   * The raw index including reserved `thumbnail.*` files. Only for consumers
   * that deal in authored UI assets (the selection-list thumbnail lookup) —
   * scene-media selection must stay on getImages().
   */
  getAllMediaFiles(): StoryMedia[] {
    return this.allMedia;
  }

  /**
   * Convert a file path to a displayable URL
   */
  getDisplayUrl(filePath: string): string {
    // Use Tauri's convertFileSrc to get a proper asset URL
    return convertFileSrc(filePath);
  }

  /**
   * Find the best matching image for a query
   */
  findImage(query: string): MediaSearchResult {
    if (this.media.length === 0) {
      return { found: false, match: null, alternatives: [] };
    }

    // Score all images
    const scored: MediaMatch[] = this.media.map((m) => ({
      media: m,
      score: calculateMatchScore(query, m),
      path: this.getDisplayUrl(m.path),
    }));

    // Sort by score descending
    scored.sort((a, b) => b.score - a.score);

    // Best match needs a minimum score
    const bestMatch = scored[0];
    if (bestMatch.score > 0) {
      return {
        found: true,
        match: bestMatch,
        alternatives: scored.slice(1, 4), // Top 3 alternatives
      };
    }

    // No good match, return first image as fallback
    return {
      found: false,
      match: scored[0],
      alternatives: scored.slice(1, 4),
    };
  }

  /**
   * Extended media search with filtering options.
   *
   * `from` accepts a single string (legacy: substring match against the full
   * path) or an array of absolute folder paths. The array form is used by the
   * outfit system to compose multiple folder restrictions (active outfit
   * folder + character root) — a candidate matches if its path starts with
   * any of the listed folders.
   */
  findMediaExtended(query: string, options: {
    not?: string;
    from?: string | string[];
    threshold?: number;
    type?: string;
  } = {}): MediaSearchResult {
    let candidates = this.media;

    if (options.from) {
      if (Array.isArray(options.from)) {
        const folders = options.from.filter((f) => f.length > 0).map(normalizeMediaPath);
        if (folders.length > 0) {
          candidates = candidates.filter((m) =>
            folders.some((folder) => normalizeMediaPath(m.path).startsWith(folder))
          );
        }
      } else {
        const subfolder = normalizeMediaPath(options.from)
          .toLowerCase()
          .replace(/^\/|\/$/g, "");
        candidates = candidates.filter((m) =>
          normalizeMediaPath(m.path).toLowerCase().includes(`/${subfolder}/`)
        );
      }
    }

    // Filter by type
    const targetKind = mediaKindForType(options.type);
    if (targetKind) {
      candidates = candidates.filter(m => m.media_type === targetKind);
    }

    if (candidates.length === 0) {
      return { found: false, match: null, alternatives: [] };
    }

    // Score all candidates
    const scored: MediaMatch[] = candidates.map(m => ({
      media: m,
      score: calculateMatchScore(query, m),
      path: this.getDisplayUrl(m.path),
    }));

    // Penalize matches containing exclusion terms
    if (options.not) {
      const exclusions = options.not.split(',').map(t => t.trim().toLowerCase());
      for (const item of scored) {
        const fname = item.media.filename.toLowerCase();
        for (const term of exclusions) {
          if (fname.includes(term)) {
            item.score = 0;
          }
        }
      }
    }

    scored.sort((a, b) => b.score - a.score);

    const best = scored[0];
    const threshold = (options.threshold ?? 0) * 100; // normalize to match scoring scale

    if (best.score >= threshold && best.score > 0) {
      return {
        found: true,
        match: best,
        alternatives: scored.slice(1, 4),
      };
    }

    // Below threshold — return best candidate as fallback so callers can
    // still show *something* from the requested folder rather than falling
    // through to the full unfiltered search.
    return {
      found: false,
      match: best,
      alternatives: scored.slice(1, 4),
    };
  }

  /**
   * Find media by its full path — the unique identity key. Explicit file
   * names resolve through `resolveExplicitMediaFile` (scope-aware), never a
   * library-wide basename lookup: identically-named images in different
   * folders (character outfits, two characters' `front.png`) share a basename
   * but not a path.
   */
  findByPath(path: string): StoryMedia | null {
    return this.media.find((m) => m.path === path) ?? null;
  }

  /**
   * Preload an image for smoother transitions
   */
  preload(filePath: string): Promise<void> {
    if (this.preloadedImages.has(filePath)) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        this.preloadedImages.set(filePath, img);
        resolve();
      };
      img.onerror = () => {
        reject(new Error(`Failed to preload: ${filePath}`));
      };
      img.src = this.getDisplayUrl(filePath);
    });
  }

  /**
   * Preload likely next images based on current context
   */
  async preloadLikely(currentQuery: string): Promise<void> {
    const result = this.findImage(currentQuery);

    // Preload the best match
    if (result.match) {
      await this.preload(result.match.media.path).catch(() => {});
    }

    // Preload alternatives
    for (const alt of result.alternatives) {
      await this.preload(alt.media.path).catch(() => {});
    }
  }

  /**
   * Preload all images (for small media libraries)
   */
  async preloadAll(): Promise<void> {
    const promises = this.media.map((m) =>
      this.preload(m.path).catch(() => {})
    );
    await Promise.all(promises);
  }

  /**
   * Get the current displayed image path
   */
  getCurrentImage(): string | null {
    return this.currentImage;
  }

  /**
   * Set the current image and preload nearby images
   */
  async setCurrentImage(query: string): Promise<string | null> {
    const result = this.findImage(query);

    if (result.match) {
      this.currentImage = result.match.path;

      // Preload alternatives in background
      result.alternatives.forEach((alt) => {
        this.preload(alt.media.path).catch(() => {});
      });

      return this.currentImage;
    }

    return null;
  }

  /**
   * Clear preloaded images to free memory
   */
  clearPreloaded(): void {
    this.preloadedImages.clear();
  }
}

// Singleton instance
let mediaService: MediaService | null = null;

/**
 * Get or create the MediaService instance
 */
export function getMediaService(): MediaService {
  if (!mediaService) {
    mediaService = new MediaService();
  }
  return mediaService;
}

/**
 * Reset the media service (for testing or switching stories)
 */
export function resetMediaService(): void {
  if (mediaService) {
    mediaService.clearPreloaded();
  }
  mediaService = null;
}
