import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// convertFileSrc is a Tauri runtime API; stub it so getDisplayUrl works in node.
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => `asset://${p}`,
}));

import {
  MediaService,
  normalizeMediaPath,
  normalizeStorySubfolder,
  nextPlaylistIndex,
  randomPlaylistIndex,
  isPathUnderFolder,
  pathInAllowedFolders,
  folderAdmitsPath,
  storyCastFolder,
  isStoryCastPath,
  buildScopeTiers,
  IMAGE_EXTENSIONS,
  hasMediaExtension,
  hasVideoExtension,
  isReservedThumbnail,
  mediaKindForType,
  filterVisualMedia,
  visualKindOfPath,
  resolveExplicitMediaFile,
  isExplicitMediaPath,
  type ExplicitFileScope,
} from "./mediaService";
import type { StoryMedia } from "$lib/bridge";

function media(path: string, filename: string): StoryMedia {
  return { filename, path, description_path: null, media_type: "Image" };
}

describe("# media_type: kind helpers", () => {
  it("maps the tag values to the StoryMedia kind (any/unset/unknown → no restriction)", () => {
    expect(mediaKindForType("photo")).toBe("Image");
    expect(mediaKindForType(" Video ")).toBe("Video");
    expect(mediaKindForType("any")).toBeNull();
    expect(mediaKindForType(undefined)).toBeNull();
    expect(mediaKindForType(null)).toBeNull();
    expect(mediaKindForType("image")).toBeNull(); // not in the enum — the lint flags it
  });

  it("keeps displayable media only, optionally one kind; audio never", () => {
    const list = [
      { media_type: "Image", path: "a.jpg" },
      { media_type: "Video", path: "b.mp4" },
      { media_type: "Audio", path: "c.mp3" },
    ];
    expect(filterVisualMedia(list, null).map((m) => m.path)).toEqual(["a.jpg", "b.mp4"]);
    expect(filterVisualMedia(list, "Video").map((m) => m.path)).toEqual(["b.mp4"]);
    expect(filterVisualMedia(list, "Image").map((m) => m.path)).toEqual(["a.jpg"]);
  });

  it("classifies a path by extension", () => {
    expect(visualKindOfPath("/x/clip.MOV")).toBe("Video");
    expect(visualKindOfPath("/x/photo.jpg")).toBe("Image");
  });
});

describe("nextPlaylistIndex — cyclable cursor", () => {
  it("advances forward and wraps to 0 past the end", () => {
    expect(nextPlaylistIndex(0, 1, 3)).toBe(1);
    expect(nextPlaylistIndex(1, 1, 3)).toBe(2);
    expect(nextPlaylistIndex(2, 1, 3)).toBe(0); // wrap: 1,2,3 -> 1,2 ... -> 0
  });

  it("advances backward and wraps to the end past 0", () => {
    expect(nextPlaylistIndex(0, -1, 3)).toBe(2);
    expect(nextPlaylistIndex(2, -1, 3)).toBe(1);
  });

  it("returns 0 for an empty playlist", () => {
    expect(nextPlaylistIndex(0, 1, 0)).toBe(0);
    expect(nextPlaylistIndex(5, -1, 0)).toBe(0);
  });

  it("models the user's 5-tap example over a 3-item list (1,2,3,1,2)", () => {
    const count = 3;
    let i = 0; // showing item 0 already
    const seen: number[] = [];
    for (let tap = 0; tap < 5; tap++) {
      i = nextPlaylistIndex(i, 1, count);
      seen.push(i);
    }
    expect(seen).toEqual([1, 2, 0, 1, 2]);
  });
});

describe("randomPlaylistIndex — avoid-immediate-repeat random cursor", () => {
  it("returns 0 for empty or single-item pools", () => {
    expect(randomPlaylistIndex(0, 0)).toBe(0);
    expect(randomPlaylistIndex(1, 0)).toBe(0);
  });

  it("never returns the current index when the pool has 2+ items", () => {
    const count = 4;
    for (let current = 0; current < count; current++) {
      // Sweep the whole rng range [0,1) at fine granularity.
      for (let s = 0; s < 1000; s++) {
        const rng = () => s / 1000;
        const pick = randomPlaylistIndex(count, current, rng);
        expect(pick).not.toBe(current);
        expect(pick).toBeGreaterThanOrEqual(0);
        expect(pick).toBeLessThan(count);
      }
    }
  });

  it("covers every OTHER index (uniform over the non-current items)", () => {
    const count = 5;
    const current = 2;
    const seen = new Set<number>();
    for (let s = 0; s < 1000; s++) {
      seen.add(randomPlaylistIndex(count, current, () => s / 1000));
    }
    // Every index except `current` is reachable; `current` never is.
    expect([...seen].sort((a, b) => a - b)).toEqual([0, 1, 3, 4]);
  });

  it("strictly alternates a 2-item pool", () => {
    // Any rng value maps to the sole other index.
    expect(randomPlaylistIndex(2, 0, () => 0)).toBe(1);
    expect(randomPlaylistIndex(2, 0, () => 0.99)).toBe(1);
    expect(randomPlaylistIndex(2, 1, () => 0)).toBe(0);
    expect(randomPlaylistIndex(2, 1, () => 0.99)).toBe(0);
  });

  it("clamps a max-valued rng (never yields count via floor edge)", () => {
    // rng() must be < 1, but guard the boundary defensively.
    expect(randomPlaylistIndex(3, 0, () => 0.9999999)).toBeLessThan(3);
  });
});

describe("normalizeMediaPath", () => {
  it("converts backslashes to forward slashes (Windows → comparable)", () => {
    expect(normalizeMediaPath("C:\\story\\media\\a.jpg")).toBe("C:/story/media/a.jpg");
  });
});

describe("isPathUnderFolder — boundary-guarded folder restriction", () => {
  it("includes files in a nested subfolder (the outfit-cycling root cause)", () => {
    // allowedFolders keyed on the outfit root must still match its subfolders.
    expect(
      isPathUnderFolder("characters/hero/outfit/01/front.png", "characters/hero/outfit")
    ).toBe(true);
  });

  it("matches the folder itself and direct children", () => {
    expect(isPathUnderFolder("chars/x/ladder/1/a.png", "chars/x/ladder/1")).toBe(true);
    expect(isPathUnderFolder("chars/x/ladder/1", "chars/x/ladder/1")).toBe(true);
  });

  it("does NOT let `ladder/1` prefix-match the sibling `ladder/10`", () => {
    expect(isPathUnderFolder("chars/x/ladder/10/a.png", "chars/x/ladder/1")).toBe(false);
  });

  it("is trailing-slash agnostic on the folder argument", () => {
    const p = "chars/x/outfit/02/back.png";
    expect(isPathUnderFolder(p, "chars/x/outfit")).toBe(
      isPathUnderFolder(p, "chars/x/outfit/")
    );
    expect(isPathUnderFolder(p, "chars/x/outfit/")).toBe(true);
  });

  it("normalizes cross-OS separators on both arguments", () => {
    expect(isPathUnderFolder("C:\\chars\\x\\outfit\\01\\front.png", "C:/chars/x/outfit")).toBe(
      true
    );
  });
});

describe("pathInAllowedFolders — any-of restriction", () => {
  const folders = ["chars/hero/outfit", "stories/demo/media"];

  it("keeps files under any allowed folder, including subfolders", () => {
    expect(pathInAllowedFolders("chars/hero/outfit/01/front.png", folders)).toBe(true);
    expect(pathInAllowedFolders("stories/demo/media/bg.png", folders)).toBe(true);
  });

  it("drops files outside every allowed folder", () => {
    expect(pathInAllowedFolders("chars/hero/lora/train01.png", folders)).toBe(false);
    expect(pathInAllowedFolders("chars/villain/outfit/01/front.png", folders)).toBe(false);
  });
});

describe("story media = the whole story folder minus its characters/ cast", () => {
  const S = "/root/stories/demo";
  const CAST = `${S}/characters/bob`;

  it("storyCastFolder / isStoryCastPath name only the top-level characters/ subtree", () => {
    expect(storyCastFolder(S)).toBe(`${S}/characters`);
    expect(storyCastFolder(`${S}/`)).toBe(`${S}/characters`);
    expect(isStoryCastPath(`${CAST}/front.png`, S)).toBe(true);
    expect(isStoryCastPath(`${S}/Characters/bob/front.png`, S)).toBe(true);
    expect(isStoryCastPath(`${S}/props/characters/statue.png`, S)).toBe(false);
    expect(isStoryCastPath(`${S}/characters.png`, S)).toBe(false);
    expect(isStoryCastPath(`${S}/characters`, S)).toBe(false);
  });

  it("the story tier admits files anywhere in the story (any folder name), never the cast", () => {
    const story = [S];
    for (const p of [`${S}/scene.png`, `${S}/media/evidence/letter.png`, `${S}/evidence/letter.png`, `${S}/props/characters/statue.png`]) {
      expect(pathInAllowedFolders(p, story, S), p).toBe(true);
    }
    expect(pathInAllowedFolders(`${CAST}/front.png`, story, S)).toBe(false);
    // media_from: characters (the cast folder itself) is not a way in either.
    expect(pathInAllowedFolders(`${CAST}/front.png`, [`${S}/characters`], S)).toBe(false);
  });

  it("a cast member's media is reachable as that character (its root or an outfit inside it)", () => {
    expect(pathInAllowedFolders(`${CAST}/front.png`, [CAST, S], S)).toBe(true);
    expect(pathInAllowedFolders(`${CAST}/outfit/01/a.png`, [`${CAST}/outfit/01`], S)).toBe(true);
    expect(folderAdmitsPath(`${CAST}/front.png`, CAST, S)).toBe(true);
    expect(folderAdmitsPath(`${CAST}/front.png`, S, S)).toBe(false);
  });

  it("without a storyPath the filter is a plain prefix test (back-compat for character-only scopes)", () => {
    expect(pathInAllowedFolders(`${CAST}/front.png`, [S])).toBe(true);
  });
});

describe("normalizeStorySubfolder — media_from story-relative forms", () => {
  it("strips leading '/', './' and trailing '/' (all in-grammar)", () => {
    expect(normalizeStorySubfolder("/forest")).toBe("forest");
    expect(normalizeStorySubfolder("forest/")).toBe("forest");
    expect(normalizeStorySubfolder("./forest")).toBe("forest");
    expect(normalizeStorySubfolder("close_ups/intro")).toBe("close_ups/intro");
  });

  it("normalizes cross-OS separators and empties degenerate values", () => {
    expect(normalizeStorySubfolder("close_ups\\intro")).toBe("close_ups/intro");
    expect(normalizeStorySubfolder("/")).toBe("");
    expect(normalizeStorySubfolder("")).toBe("");
  });
});

describe("buildScopeTiers — the frozen scope matrix (outfit states × media_from forms)", () => {
  const storyPath = "/root/stories/demo";
  const charPath = "/root/characters/trainer";
  const outfitFolder = "/root/characters/trainer/workout";

  it("speaker + active outfit: pass 1 = outfit layer + story, pass 2 = character + story", () => {
    const tiers = buildScopeTiers({ kind: "speaker", outfitFolder, charPath, storyPath });
    expect(tiers).toEqual({
      primary: [outfitFolder, storyPath],
      fallback: [charPath, storyPath],
    });
    // Two distinct tiers → the no-match broaden is armed.
    expect(tiers!.fallback).not.toBe(tiers!.primary);
  });

  it("speaker, no outfit: flat character + story (nothing to broaden to)", () => {
    const tiers = buildScopeTiers({ kind: "speaker", charPath, storyPath });
    expect(tiers!.primary).toEqual([charPath, storyPath]);
    expect(tiers!.fallback).toBe(tiers!.primary); // flat = same array reference
  });

  it("media_from slot + active outfit: outfit layer → whole character, story media excluded", () => {
    const tiers = buildScopeTiers({ kind: "slot", outfitFolder, charPath, storyPath });
    expect(tiers).toEqual({ primary: [outfitFolder], fallback: [charPath] });
    expect(tiers!.primary).not.toContain(storyPath);
    expect(tiers!.fallback).not.toContain(storyPath);
  });

  it("media_from slot, no outfit: flat whole character", () => {
    const tiers = buildScopeTiers({ kind: "slot", charPath, storyPath });
    expect(tiers!.primary).toEqual([charPath]);
    expect(tiers!.fallback).toBe(tiers!.primary);
  });

  it("media_from story subfolder: flat, normalized under the story root — outfit ignored", () => {
    for (const form of ["forest/", "/forest", "./forest"]) {
      const tiers = buildScopeTiers({
        kind: "storyFolder",
        storyPath,
        storySubfolder: form,
        outfitFolder,
      });
      expect(tiers!.primary).toEqual([`${storyPath}/forest`]);
      expect(tiers!.fallback).toBe(tiers!.primary);
    }
    const nested = buildScopeTiers({
      kind: "storyFolder",
      storyPath,
      storySubfolder: "close_ups/intro",
    });
    expect(nested!.primary).toEqual([`${storyPath}/close_ups/intro`]);
  });

  it("media_from story: flat story media root — outfit ignored", () => {
    const tiers = buildScopeTiers({ kind: "story", storyPath, outfitFolder, charPath });
    expect(tiers!.primary).toEqual([storyPath]);
    expect(tiers!.fallback).toBe(tiers!.primary);
  });

  it("no speaker, no media_from: flat story media root", () => {
    const tiers = buildScopeTiers({ kind: "none", storyPath });
    expect(tiers!.primary).toEqual([storyPath]);
    expect(tiers!.fallback).toBe(tiers!.primary);
  });

  it("returns null when nothing is resolvable (caller searches all)", () => {
    expect(buildScopeTiers({ kind: "none", storyPath: null })).toBeNull();
    expect(buildScopeTiers({ kind: "story", storyPath: null })).toBeNull();
    expect(buildScopeTiers({ kind: "slot", charPath: null, outfitFolder })).toBeNull();
    expect(buildScopeTiers({ kind: "speaker", charPath: null, storyPath: null })).toBeNull();
    expect(buildScopeTiers({ kind: "storyFolder", storyPath, storySubfolder: "/" })).toBeNull();
    expect(buildScopeTiers({ kind: "storyFolder", storyPath: null, storySubfolder: "forest" })).toBeNull();
  });

  it("speaker + outfit but inline character (no charPath): flat, no broaden tier", () => {
    const tiers = buildScopeTiers({ kind: "speaker", outfitFolder, charPath: null, storyPath });
    expect(tiers!.primary).toEqual([outfitFolder, storyPath]);
    expect(tiers!.fallback).toBe(tiers!.primary);
  });

  it("trims a trailing slash off the story root before joining a subfolder", () => {
    const tiers = buildScopeTiers({
      kind: "storyFolder",
      storyPath: `${storyPath}/`,
      storySubfolder: "forest",
    });
    expect(tiers!.primary).toEqual([`${storyPath}/forest`]);
  });
});

describe("isReservedThumbnail — thumbnail.* basename detection", () => {
  it("matches thumbnail.<image ext> in any folder, any case", () => {
    expect(isReservedThumbnail("/c/formal/thumbnail.png")).toBe(true);
    expect(isReservedThumbnail("/c/workout/1/Thumbnail.WEBP")).toBe(true);
    expect(isReservedThumbnail("C:\\chars\\t\\formal\\thumbnail.jpg")).toBe(true);
  });

  it("does not match near-misses", () => {
    expect(isReservedThumbnail("/c/formal/my_thumbnail.png")).toBe(false);
    expect(isReservedThumbnail("/c/formal/thumbnail.mp4")).toBe(false);
    expect(isReservedThumbnail("/c/thumbnail.png/photo.jpg")).toBe(false);
    expect(isReservedThumbnail("/c/formal/thumbnails.png")).toBe(false);
  });
});

describe("MediaService — reserved thumbnails excluded from scene selection", () => {
  const svc = new MediaService();
  svc.initialize("/root/stories/demo", [
    media("/root/chars/t/formal/thumbnail.png", "thumbnail.png"),
    media("/root/chars/t/formal/suit.jpg", "suit.jpg"),
  ]);

  it("getImages() filters thumbnail.* out; getAllMediaFiles() keeps it", () => {
    expect(svc.getImages().map((m) => m.filename)).toEqual(["suit.jpg"]);
    expect(svc.getAllMediaFiles().map((m) => m.filename)).toEqual([
      "thumbnail.png",
      "suit.jpg",
    ]);
  });

  it("exact-path lookups never resolve a reserved thumbnail", () => {
    expect(svc.findByPath("/root/chars/t/formal/thumbnail.png")).toBeNull();
  });
});

describe("resolveExplicitMediaFile — explicit files walk the scope ladder", () => {
  const S = "/root/stories/demo";
  const HOST = "/root/chars/host";
  const OUTFIT = `${HOST}/outfit/01`;
  const RIVAL = "/root/chars/rival";
  const at = (path: string) => media(path, path.split("/").pop()!);
  // The rival's front.png is listed FIRST: a library-wide basename lookup
  // (the old behavior) would show it for the host.
  const library = [
    at(`${RIVAL}/front.png`),
    at(`${HOST}/front.png`),
    at(`${OUTFIT}/front.png`),
    at(`${HOST}/outfit/02/side.png`),
    at(`${RIVAL}/only_rival.png`),
    at(`${S}/media/cart.jpg`),
    at(`${S}/workout/01.jpg`),
    at(`${HOST}/poses/a.png`),
    at(`${RIVAL}/poses/a.png`),
    at(`${RIVAL}/workout/02.jpg`),
  ];
  const speaker = (worn: boolean): ExplicitFileScope => ({
    tiers: buildScopeTiers({ kind: "speaker", charPath: HOST, storyPath: S, outfitFolder: worn ? OUTFIT : null }),
    storyPath: S,
    charPath: HOST,
    outfitFolder: worn ? OUTFIT : null,
    otherCharPaths: [RIVAL],
  });

  it("the speaker's outfit-layer front.png beats another loaded character's", () => {
    const r = resolveExplicitMediaFile("front.png", library, speaker(true));
    expect(r.item?.path).toBe(`${OUTFIT}/front.png`);
    expect(r.tier).toBe(1);
    expect(r.outsideScope).toBe(false);
    expect(r.duplicates).toEqual([]); // the host root + rival copies are outside tier 1
  });

  it("a file only in the rest of the character resolves in tier 2", () => {
    const r = resolveExplicitMediaFile("side.png", library, speaker(true));
    expect(r.item?.path).toBe(`${HOST}/outfit/02/side.png`);
    expect(r.tier).toBe(2);
    expect(r.outsideScope).toBe(false);
  });

  it("a file only in another character's folder is tier 3 — shown, flagged outside scope", () => {
    const r = resolveExplicitMediaFile("only_rival.png", library, speaker(true));
    expect(r.item?.path).toBe(`${RIVAL}/only_rival.png`);
    expect(r.tier).toBe(3);
    expect(r.outsideScope).toBe(true);
  });

  it("not found anywhere → null, with the rungs it checked", () => {
    const r = resolveExplicitMediaFile("gone.png", library, speaker(true));
    expect(r.item).toBeNull();
    expect(r.tier).toBeNull();
    expect(r.searched).toHaveLength(3);
    expect(r.searched[2]).toBe("every loaded folder");
  });

  it("un-dressed speaker: tier 1 = whole character + story; duplicates → shallowest wins and are reported", () => {
    const r = resolveExplicitMediaFile("front.png", library, speaker(false));
    expect(r.tier).toBe(1);
    expect(r.item?.path).toBe(`${HOST}/front.png`);
    expect(r.duplicates.map((m) => m.path)).toEqual([`${HOST}/front.png`, `${OUTFIT}/front.png`]);
  });

  it("tie-break order: exact case › outfit layer › rest of character › story › other character › shallowest › A–Z", () => {
    const lib = [
      at(`${S}/media/Door.png`),
      at(`${HOST}/door.png`),
      at(`${S}/media/deep/x/y/k.png`),
      at(`${HOST}/b/c/d/k.png`),
      at(`${OUTFIT}/z/z/z/k.png`),
      at(`${S}/characters/cast/k.png`), // story-owned cast member, under the story root
      at(`${HOST}/b/m.png`),
      at(`${HOST}/a/m.png`),
    ];
    const scope: ExplicitFileScope = { ...speaker(true), otherCharPaths: [`${S}/characters/cast`] };
    // Tier 1 (outfit + story): the exact-case story file beats a case-folded one.
    expect(resolveExplicitMediaFile("Door.png", lib, speaker(false)).item?.path).toBe(`${S}/media/Door.png`);
    expect(resolveExplicitMediaFile("door.png", lib, speaker(false)).item?.path).toBe(`${HOST}/door.png`);
    // Specificity beats depth: the deep outfit-layer copy wins. The story-owned
    // cast member's copy is NOT story media (it sits under <story>/characters/),
    // so it is outside tier 1 entirely.
    const k = resolveExplicitMediaFile("k.png", lib, scope);
    expect(k.duplicates.map((m) => m.path)).toEqual([
      `${OUTFIT}/z/z/z/k.png`,
      `${S}/media/deep/x/y/k.png`,
    ]);
    // Only in the cast → tier 3 (a loaded character outside the speaker's scope).
    const castOnly = resolveExplicitMediaFile("solo.png", [...lib, at(`${S}/characters/cast/solo.png`)], scope);
    expect(castOnly.tier).toBe(3);
    expect(castOnly.outsideScope).toBe(true);
    // Same folder rank and depth → A–Z by full path.
    expect(resolveExplicitMediaFile("m.png", lib, speaker(false)).item?.path).toBe(`${HOST}/a/m.png`);
  });

  it("an unresolved media_from (null tiers) searches every loaded folder as tier 1, not 'outside scope'", () => {
    const r = resolveExplicitMediaFile("only_rival.png", library, { ...speaker(false), tiers: null });
    expect(r.tier).toBe(1);
    expect(r.outsideScope).toBe(false);
  });

  it("a '/' path: <story>/X first (leading ./ and / normalized)", () => {
    for (const src of ["workout/01.jpg", "/workout/01.jpg", "./workout/01.jpg", "media\\cart.jpg"]) {
      const r = resolveExplicitMediaFile(src, library, speaker(true));
      expect(r.form).toBe("path");
      expect(r.tier, src).toBe(1);
    }
  });

  it("a '/' path is literal from the story root — media/ is never implied", () => {
    const lib = [...library, at(`${S}/media/evidence/letter.png`)];
    // evidence/letter.png names <story>/evidence/letter.png, which doesn't exist.
    const bare = resolveExplicitMediaFile("evidence/letter.png", lib, speaker(true));
    expect(bare.item).toBeNull();
    expect(bare.searched).toEqual([`${S}/evidence/letter.png`, `${HOST}/evidence/letter.png`]);
    // Naming the folder the file is actually in resolves it.
    const literal = resolveExplicitMediaFile("media/evidence/letter.png", lib, speaker(true));
    expect(literal.item?.path).toBe(`${S}/media/evidence/letter.png`);
    expect(literal.tier).toBe(1);
    // And a file at <story>/evidence/ is found by the plain path.
    const plain = resolveExplicitMediaFile("evidence/letter.png", [...lib, at(`${S}/evidence/letter.png`)], speaker(true));
    expect(plain.item?.path).toBe(`${S}/evidence/letter.png`);
  });

  it("a '/' path into the story's characters/ cast is not story media — only the character step reaches it", () => {
    const CAST = `${S}/characters/bob`;
    const lib = [...library, at(`${CAST}/front.png`)];
    const viaStory = resolveExplicitMediaFile("characters/bob/front.png", lib, speaker(false));
    expect(viaStory.item).toBeNull();
    expect(viaStory.searched).toEqual([`${HOST}/characters/bob/front.png`]);
    // Scoped to the cast member, its character-relative path resolves (step 2).
    const viaChar = resolveExplicitMediaFile("front.png", lib, {
      ...speaker(false), tiers: buildScopeTiers({ kind: "slot", charPath: CAST }), charPath: CAST, otherCharPaths: [HOST],
    });
    expect(viaChar.item?.path).toBe(`${CAST}/front.png`);
  });

  it("a '/' path falls back to the scoped character's folder, exactly", () => {
    const r = resolveExplicitMediaFile("poses/a.png", library, speaker(true));
    expect(r.item?.path).toBe(`${HOST}/poses/a.png`);
    expect(r.tier).toBe(2);
    // # media_from: rival → the slot's character takes step 2 instead.
    const fromRival = resolveExplicitMediaFile("poses/a.png", library, {
      ...speaker(false), charPath: RIVAL, otherCharPaths: [HOST],
    });
    expect(fromRival.item?.path).toBe(`${RIVAL}/poses/a.png`);
  });

  it("a '/' path never suffix-matches into an unrelated character folder", () => {
    // Only the rival has workout/02.jpg; the speaker is the host.
    const r = resolveExplicitMediaFile("workout/02.jpg", library, speaker(true));
    expect(r.item).toBeNull();
    expect(r.searched).toEqual([`${S}/workout/02.jpg`, `${HOST}/workout/02.jpg`]);
  });

  it("media_from: story / a story folder (no character) skips step 2", () => {
    const r = resolveExplicitMediaFile("poses/a.png", library, {
      tiers: buildScopeTiers({ kind: "story", storyPath: S }),
      storyPath: S, charPath: null, outfitFolder: null, otherCharPaths: [HOST, RIVAL],
    });
    expect(r.item).toBeNull();
    expect(r.searched).toEqual([`${S}/poses/a.png`]);
  });

  it("is cross-OS: Windows-style roots and library paths still resolve", () => {
    const winLib = [media("C:\\stories\\demo\\workout\\01.jpg", "01.jpg")];
    const r = resolveExplicitMediaFile("workout/01.jpg", winLib, {
      tiers: null, storyPath: "C:\\stories\\demo", charPath: null, outfitFolder: null, otherCharPaths: [],
    });
    expect(r.item?.filename).toBe("01.jpg");
  });

  it("isExplicitMediaPath treats either separator as a path", () => {
    expect(isExplicitMediaPath("a/b.png")).toBe(true);
    expect(isExplicitMediaPath("a\\b.png")).toBe(true);
    expect(isExplicitMediaPath("b.png")).toBe(false);
  });
});

describe("MediaService.findMediaExtended — cross-OS folder filter", () => {
  it("matches an absolute folder prefix regardless of separators", () => {
    const svc = new MediaService();
    svc.initialize("/root/stories/demo", [
      media("/root/stories/demo/workout/squat.jpg", "squat.jpg"),
      media("/root/stories/demo/media/street.jpg", "street.jpg"),
    ]);
    const res = svc.findMediaExtended("squat", { from: ["/root/stories/demo/workout"] });
    expect(res.match?.media.filename).toBe("squat.jpg");
  });
});

describe("media extension lists — pinned to the Rust canon", () => {
  it("IMAGE_EXTENSIONS matches src-tauri/src/fs/walk.rs exactly", () => {
    // The Rust list is the single source of truth (walker invariant); parse it
    // out of the source so the two sides can never drift silently.
    const walkRs = readFileSync(
      join(__dirname, "../../src-tauri/src/fs/walk.rs"),
      "utf-8"
    );
    const match = walkRs.match(
      /pub const IMAGE_EXTENSIONS[^=]*=\s*&\[([^\]]+)\]/
    );
    expect(match, "IMAGE_EXTENSIONS const not found in walk.rs").toBeTruthy();
    const rustList = [...match![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect([...IMAGE_EXTENSIONS]).toEqual(rustList);
  });

  it("hasMediaExtension covers images (incl. bmp/avif) and videos, not tiff", () => {
    expect(hasMediaExtension("photo.bmp")).toBe(true);
    expect(hasMediaExtension("photo.AVIF")).toBe(true);
    // TIFF only displays on macOS — blocked so it can't be indexed and picked.
    expect(hasMediaExtension("scan.TIFF")).toBe(false);
    expect(hasMediaExtension("clip.mp4")).toBe(true);
    expect(hasMediaExtension("notes.txt")).toBe(false);
    expect(hasMediaExtension("a beach at sunset")).toBe(false);
  });

  it("hasVideoExtension distinguishes videos from images", () => {
    expect(hasVideoExtension("clip.MOV")).toBe(true);
    expect(hasVideoExtension("photo.png")).toBe(false);
  });
});
