import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { InkEngine } from "$lib/inkEngine";
import type { Story } from "$lib/bridge";
import type { SaveSnapshot, SaveVersions } from "./saveTypes";
import {
  INKJS_UPSTREAM_VERSION,
  INK_MIN_LOADABLE_SAVE_STATE_VERSION,
  INK_SAVE_STATE_VERSION,
  assessSaveCompatibility,
  buildSaveVersions,
  currentVersionsFor,
  describeStoryVersion,
  isSaveFromChangedStory,
  storyUpdatedLoadError,
} from "./saveVersions";

const HASH_A = `blake3:${"a1".repeat(32)}`;
const HASH_B = `blake3:${"b2".repeat(32)}`;

function story(overrides: {
  hash?: string;
  version?: string | null;
  schema?: string | null;
  effective?: string | null;
  max?: string;
} = {}): Pick<Story, "metadata" | "content_hash"> {
  return {
    content_hash: overrides.hash ?? HASH_A,
    metadata: {
      title: "T",
      description: null,
      author: null,
      version: overrides.version === undefined ? "2" : overrides.version,
      agentic_ink_schema: overrides.schema === undefined ? "1.7" : overrides.schema,
      schema_compatibility: {
        status: "supported",
        requested: overrides.schema ?? null,
        effective: overrides.effective === undefined ? "1.7" : overrides.effective,
        minimum_supported: "1.0",
        maximum_supported: overrides.max ?? "1.7",
        message: "",
        detail: null,
      },
      tags: [],
      estimated_minutes: null,
      compatible_characters: [],
      content_warnings: [],
      direction: null,
      game_engine: null,
      llm_url: null,
      llm_sha256: null,
    },
  };
}

function savedWith(versions: Partial<SaveVersions> | null | undefined): Pick<SaveSnapshot, "versions"> {
  if (versions === null || versions === undefined) return { versions };
  return { versions: { ...buildSaveVersions(story(), "0.1.0"), ...versions } };
}

describe("engine version constants", () => {
  it("mirror the vendored fork (UPSTREAM_VERSION + StoryState constants)", () => {
    expect(readFileSync("src/lib/ink/UPSTREAM_VERSION", "utf8").trim()).toBe(INKJS_UPSTREAM_VERSION);

    const engine = new InkEngine();
    expect(engine.loadFromSource("Hello.\n-> END\n")).toBe(true);
    const state = JSON.parse(engine.getState()!);
    expect(state.inkSaveVersion).toBe(INK_SAVE_STATE_VERSION);
    const runtime = (engine as unknown as {
      story: { state: { kInkSaveStateVersion: number; kMinCompatibleLoadVersion: number } };
    }).story.state;
    expect(runtime.kInkSaveStateVersion).toBe(INK_SAVE_STATE_VERSION);
    expect(runtime.kMinCompatibleLoadVersion).toBe(INK_MIN_LOADABLE_SAVE_STATE_VERSION);
  });
});

describe("buildSaveVersions", () => {
  it("records every provenance field and survives a JSON round trip", () => {
    const versions = buildSaveVersions(story({ version: "3", schema: "1.6", effective: "1.6" }), "0.1.0");
    expect(versions).toEqual({
      app: "0.1.0",
      inkjs: INKJS_UPSTREAM_VERSION,
      ink_save_state: INK_SAVE_STATE_VERSION,
      story_schema: "1.6",
      effective_schema: "1.6",
      max_supported_schema: "1.7",
      story_version: "3",
      story_hash: HASH_A,
    });
    expect(JSON.parse(JSON.stringify({ versions })).versions).toEqual(versions);
  });

  it("records undeclared _version / schema as null", () => {
    const versions = buildSaveVersions(story({ version: null, schema: null }), null);
    expect(versions.story_version).toBeNull();
    expect(versions.story_schema).toBeNull();
    expect(versions.app).toBeNull();
  });
});

describe("assessSaveCompatibility", () => {
  const current = currentVersionsFor(story(), "0.1.0");

  it("loads saves without a versions block exactly as before (no warning)", () => {
    expect(assessSaveCompatibility(savedWith(undefined), current)).toEqual({ kind: "ok" });
    expect(assessSaveCompatibility(savedWith(null), current)).toEqual({ kind: "ok" });
  });

  it("treats the byte-frozen golden v1 autosave as an ordinary old save", () => {
    const golden = JSON.parse(
      readFileSync(
        "src-tauri/tests-fixtures/player_data/v1/userdata/saves/fixture_story/autosave.json",
        "utf8",
      ),
    ) as SaveSnapshot;
    expect(golden.save_version).toBe("1");
    expect(assessSaveCompatibility(golden, current)).toEqual({ kind: "ok" });
  });

  it("is ok when the story is unchanged", () => {
    expect(assessSaveCompatibility(savedWith({}), current)).toEqual({ kind: "ok" });
  });

  it("flags a changed story (hash differs) but still lets it load", () => {
    const result = assessSaveCompatibility(
      savedWith({ story_hash: HASH_B, story_version: "1" }),
      current,
    );
    expect(result.kind).toBe("story_changed");
    if (result.kind !== "story_changed") return;
    expect(result.change).toMatchObject({
      saved_version: "1",
      current_version: "2",
      saved_hash: HASH_B,
      current_hash: HASH_A,
    });
    expect(result.message).toContain("Story changed since this save");
    expect(result.message).toContain("saved v1 · b2b2b2b2");
    expect(result.message).toContain("now v2 · a1a1a1a1");
  });

  it("does not guess when either side has no hash", () => {
    expect(assessSaveCompatibility(savedWith({ story_hash: null }), current).kind).toBe("ok");
    expect(
      assessSaveCompatibility(savedWith({ story_hash: HASH_B }), { ...current, story_hash: null }).kind,
    ).toBe("ok");
  });

  it("refuses a save whose ink save format is newer than this engine reads", () => {
    const result = assessSaveCompatibility(
      savedWith({ ink_save_state: INK_SAVE_STATE_VERSION + 1, app: "9.0.0" }),
      current,
    );
    expect(result.kind).toBe("refuse");
    if (result.kind !== "refuse") return;
    expect(result.message).toContain("newer version of Agentic Story (saved with Agentic Story 9.0.0)");
    expect(result.message).toContain(`ink save format ${INK_SAVE_STATE_VERSION + 1}`);
    expect(result.message).toContain("The save file was not changed.");
  });

  it("refuses a save whose ink save format is older than this engine can read", () => {
    const result = assessSaveCompatibility(
      savedWith({ ink_save_state: INK_MIN_LOADABLE_SAVE_STATE_VERSION - 1 }),
      current,
    );
    expect(result.kind).toBe("refuse");
  });

  it("refuses a save played under a newer Agentic Ink schema than this build supports", () => {
    const declared = assessSaveCompatibility(
      savedWith({ story_schema: "1.9", effective_schema: "1.9" }),
      current,
    );
    expect(declared.kind).toBe("refuse");
    if (declared.kind === "refuse") {
      expect(declared.message).toContain("Agentic Ink 1.9");
      expect(declared.message).toContain("supports up to Agentic Ink 1.7");
    }
    // Undeclared story, interpreted under a newer build's schema.
    expect(
      assessSaveCompatibility(savedWith({ story_schema: null, effective_schema: "2.0" }), current).kind,
    ).toBe("refuse");
    // Older/equal schema and unparsable values never refuse.
    expect(assessSaveCompatibility(savedWith({ effective_schema: "1.2" }), current).kind).toBe("ok");
    expect(assessSaveCompatibility(savedWith({ effective_schema: "banana" }), current).kind).toBe("ok");
  });

  it("refusal wins over a story change", () => {
    const result = assessSaveCompatibility(
      savedWith({ story_hash: HASH_B, ink_save_state: 99 }),
      current,
    );
    expect(result.kind).toBe("refuse");
  });
});

describe("messages and markers", () => {
  it("names both versions when a changed story's save fails to load", () => {
    const text = storyUpdatedLoadError(
      {
        saved_version: "1",
        current_version: null,
        saved_hash: HASH_B,
        current_hash: HASH_A,
        saved_app: "0.1.0",
        current_app: "0.1.0",
      },
      new Error("ink save format incorrect, can't load."),
    );
    expect(text).toContain("This story was updated since this save was made");
    expect(text).toContain("saved: v1 · b2b2b2b2; now: unversioned · a1a1a1a1");
    expect(text).toContain("The save file was not changed.");
    expect(text).toContain("ink save format incorrect");
  });

  it("describes versions compactly", () => {
    expect(describeStoryVersion("3", HASH_A)).toBe("v3 · a1a1a1a1");
    expect(describeStoryVersion(null, null)).toBe("unversioned");
  });

  it("marks only saves with a recorded, different hash", () => {
    expect(isSaveFromChangedStory(HASH_A, HASH_B)).toBe(true);
    expect(isSaveFromChangedStory(HASH_A, HASH_A)).toBe(false);
    expect(isSaveFromChangedStory(null, HASH_A)).toBe(false);
    expect(isSaveFromChangedStory(undefined, HASH_A)).toBe(false);
    expect(isSaveFromChangedStory(HASH_A, null)).toBe(false);
  });
});
