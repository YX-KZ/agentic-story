import { describe, expect, it } from "vitest";
import type { ScriptSchemaCompatibility, StoryIndexEntry } from "./bridge";
import {
  canStartStorySchema,
  storySchemaBadgeKind,
  storySchemaBadgeText,
  storySchemaPlayHint,
} from "./storySchemaUi";

function compatibility(
  overrides: Partial<ScriptSchemaCompatibility>
): ScriptSchemaCompatibility {
  return {
    status: "supported",
    requested: "1.0",
    effective: "1.0",
    minimum_supported: "1.0",
    maximum_supported: "1.0",
    message: "Agentic Ink schema 1.0 is supported.",
    detail: null,
    ...overrides,
  };
}

function story(schema: ScriptSchemaCompatibility): StoryIndexEntry {
  return {
    id: "test",
    title: "Test Story",
    description: null,
    path: "/stories/test",
    agentic_ink_schema: schema.requested,
    schema_compatibility: schema,
    tags: [],
    compatible_characters: [],
    estimated_minutes: null,
    content_warnings: [],
    media_count: 0,
  };
}

describe("story schema UI governance", () => {
  it("blocks scripts older than the minimum supported schema", () => {
    const entry = story(
      compatibility({
        status: "too_old",
        requested: "0.9",
        effective: null,
        message: "This story targets Agentic Ink schema 0.9, which is older than this app supports.",
        detail: "Minimum supported schema is Agentic Ink 1.0.",
      })
    );

    expect(canStartStorySchema(entry)).toBe(false);
    expect(storySchemaBadgeText(entry.schema_compatibility, false)).toBe("Too old: Agentic Ink 0.9");
    expect(storySchemaBadgeKind(entry.schema_compatibility)).toBe("blocked");
    expect(storySchemaPlayHint(entry)).toContain("Minimum supported schema is Agentic Ink 1.0.");
  });

  it("blocks scripts written for a future schema (the one lint-policy hard block)", () => {
    const entry = story(
      compatibility({
        status: "future",
        requested: "2.0",
        effective: null,
        message:
          "This story requires a newer version of Agentic Story (Agentic Ink 2.0). Update the app to play it.",
        detail: "This app supports up to Agentic Ink 1.0.",
      })
    );

    expect(canStartStorySchema(entry)).toBe(false);
    expect(storySchemaBadgeText(entry.schema_compatibility, false)).toBe("Needs a newer app (Ink 2.0)");
    expect(storySchemaBadgeKind(entry.schema_compatibility)).toBe("blocked");
    expect(storySchemaPlayHint(entry)).toContain("requires a newer version of Agentic Story");
    expect(storySchemaPlayHint(entry)).toContain("supports up to Agentic Ink 1.0");
  });

  it("allows supported and assumed-supported scripts", () => {
    expect(canStartStorySchema(story(compatibility({})))).toBe(true);
    expect(storySchemaBadgeKind(compatibility({}))).toBe("ok");

    const assumed = compatibility({ status: "assumed_supported", requested: null });
    expect(canStartStorySchema(story(assumed))).toBe(true);
    expect(storySchemaBadgeKind(assumed)).toBe("warning");
  });

  it("badges a healthy story in development builds only, and problems everywhere", () => {
    const healthy = compatibility({ requested: "2.0" });
    expect(storySchemaBadgeText(healthy, true)).toBe("Ink 2.0");
    expect(storySchemaBadgeText(healthy, false)).toBeNull();

    const assumed = compatibility({ status: "assumed_supported", requested: null });
    const invalid = compatibility({ status: "invalid", requested: "two" });
    for (const isDev of [true, false]) {
      expect(storySchemaBadgeText(assumed, isDev)).toBe("No Ink version set");
      expect(storySchemaBadgeText(invalid, isDev)).toBe("Invalid Ink version");
    }
  });
});
