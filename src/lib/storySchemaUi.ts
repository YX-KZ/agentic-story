import type { ScriptSchemaCompatibility, StoryIndexEntry } from "./bridge";

export function canStartStorySchema(story: StoryIndexEntry | null | undefined): boolean {
  const status = story?.schema_compatibility.status;
  // "future" blocks too: a story declaring a newer Agentic Ink schema than
  // this engine supports is the one hard block in the lint policy.
  return status !== "too_old" && status !== "invalid" && status !== "future";
}

/** The badge on a story row. A healthy story gets one in development builds
 *  only (`showHealthy`): players need to see problems, not version numbers. */
export function storySchemaBadgeText(
  compatibility: ScriptSchemaCompatibility,
  showHealthy: boolean
): string | null {
  switch (compatibility.status) {
    case "future":
      return compatibility.requested
        ? `Needs a newer app (Ink ${compatibility.requested})`
        : "Needs a newer app";
    case "too_old":
      return `Too old: Agentic Ink ${compatibility.requested ?? "unknown"}`;
    case "invalid":
      return "Invalid Ink version";
    case "assumed_supported":
      return "No Ink version set";
    case "supported":
      return showHealthy && compatibility.requested ? `Ink ${compatibility.requested}` : null;
  }
}

export function storySchemaBadgeKind(
  compatibility: ScriptSchemaCompatibility
): "ok" | "warning" | "blocked" {
  switch (compatibility.status) {
    case "assumed_supported":
      return "warning";
    case "future":
    case "too_old":
    case "invalid":
      return "blocked";
    case "supported":
      return "ok";
  }
}

export function storySchemaPlayHint(story: StoryIndexEntry | null | undefined): string | null {
  if (!story) return null;
  const compatibility = story.schema_compatibility;
  if (
    compatibility.status === "too_old" ||
    compatibility.status === "invalid" ||
    compatibility.status === "future"
  ) {
    return compatibility.detail
      ? `${compatibility.message} ${compatibility.detail}`
      : compatibility.message;
  }
  return null;
}
