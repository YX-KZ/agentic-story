/**
 * Pins the P1.1 registry refactor: the sets DERIVED from the central tag
 * registry must equal, name for name, the literal lists that lived in
 * inkEngine.ts / StoryPlayer.svelte before the refactor. If one of these
 * fails after a registry edit, you changed the 1.0 API surface — that is
 * only additive-legal for brand-new names, never for moves between sets.
 */
import { describe, it, expect } from "vitest";
import {
  TAG_REGISTRY,
  TAG_FAMILIES,
  PER_BEAT_TAGS,
  EXPANDABLE_TAG_KEYS,
  MEDIA_OPTION_TAGS,
  RESERVED_VAR_PREFIXES,
  RESERVED_PREFIX_EXEMPT_VARS,
  PLAYER_IDENTITY_VARS,
  TIMER_DURATION_PRESETS,
  STORY_METADATA_VARS,
  SLOT_VARS,
  AUTHOR_TAG_PREFIX,
  RESERVED_TAG_PREFIXES,
  RESERVED_EXTERNAL_PREFIXES,
  RESERVED_EXTERNAL_FAMILY_PREFIXES,
  RESERVED_FUTURE_EXTERNALS,
  FRAMEWORK_EXTERNALS,
  reservedVarPrefixFor,
  isKnownTag,
  getTagEntry,
} from "./inkTagRegistry";

/** The exact PER_BEAT_TAGS literal from inkEngine.ts:37-87 pre-refactor. */
const ORIGINAL_PER_BEAT_TAGS = [
  "beat",
  "goal",
  "goal_choice",
  "after_exchanges",
  "stat",
  "_stats",
  "llm_scoring",
  "score_hints",
  "score_var",
  "score_range",
  "standing_target",
  "trait_observer",
  "score_hidden",
  "score_label",
  "memory_horizon",
  "memory_event",
  "memory_recall",
  "timer",
  "timer_duration",
  "timer_fail",
  "timer_idle",
  "timer_stop",
  "metronome_beats",
  "metronome_duration",
  "metronome_stop",
  "input_var",
  "hud_action",
  "_hud_actions",
  "hud_disable",
  "hud_enable",
  "hud_clear",
  "hud_uses",
  "outfit",
  "outfit_for",
  "outfit_not",
  "outfit_series",
  "media_next",
  "media_prev",
  // ---- Additive: media_random (random pick over the media_next pool) ----
  "media_random",
  // ---- Additive 1.1 names (new names only — never moves between sets) ----
  "theme",
  // ---- Additive 1.2 names (dialogue wheel) ----
  "wheel",
  "wheel_slot",
  "wheel_x",
  "wheel_y",
  "wheel_up",
  "wheel_up_right",
  "wheel_right",
  "wheel_down_right",
  "wheel_down",
  "wheel_down_left",
  "wheel_left",
  "wheel_up_left",
  "wheel_mood",
  "wheel_mode",
  "wheel_options",
  "wheel_static",
  "wheel_show_axes",
  "wheel_color_code",
  // ---- Additive 1.3 names (LLM decisions + outfit requests + shots) ----
  "decide",
  "decide_var",
  "option",
  "_options",
  "outfit_request",
  "outfit_request_for",
  "on_unresolved",
  "shot",
  // ---- Additive 1.6 names (outfit selection menu) ----
  "outfit_menu",
  "outfit_menu_for",
  // ---- 1.7: checkpoint/death flip reserved -> implemented (clearedBy
  //      "knot" -> "beatSet" — the frozen per-beat intent wired in, an
  //      additive move) + the new death_hint name ----
  "checkpoint",
  "death",
  "death_hint",
  // ---- Additive 1.8 names (planned monologues) ----
  "mark",
  "_marks",
  "on_goal",
  "on_interrupt",
  // ---- Additive 1.13 name (turns-left awareness) ----
  "exchanges_aware",
  // ---- Additive 1.15 name (conversation goals) ----
  "on_reply",
  // ---- Additive 1.17 names (HUD cooldowns + multi-id enable/disable) ----
  "hud_cooldown",
  "_hud_disables",
  "_hud_enables",
  "_hud_cooldowns",
];

/** The exact EXPANDABLE_TAG_KEYS literal from inkEngine.ts:309-329 pre-refactor. */
const ORIGINAL_EXPANDABLE_TAG_KEYS = [
  "media",
  "media_not",
  "media_from",
  "sfx",
  "scene",
  "beat",
  "goal",
  "score_label",
  "outfit",
  "outfit_not",
  "outfit_series",
  "room",
  "memory_event",
  "memory_recall",
  // ---- Additive 1.2 names (dialogue wheel) ----
  "wheel_up",
  "wheel_up_right",
  "wheel_right",
  "wheel_down_right",
  "wheel_down",
  "wheel_down_left",
  "wheel_left",
  "wheel_up_left",
  "wheel_mood",
  // ---- Additive 1.3 names ----
  "decide",
  "outfit_request",
  "shot",
  // ---- Additive 1.6 names (outfit selection menu) ----
  "outfit_menu",
  // ---- Additive 1.7 names (death screen prose; checkpoint is deliberately
  //      NOT here — its label is the slot identity, never expanded) ----
  "death",
  "death_hint",
  // ---- Additive 1.8 names (planned monologues) ----
  "mark",
  "on_interrupt",
  // ---- Additive 1.11: timing tags take $var$ (a story-computed tempo or
  //      duration; the `->` of the gate form is not a $var$ and survives) ----
  "timer",
  "timer_idle",
  "timer_duration",
  "metronome_bpm",
  "metronome_beats",
  "metronome_duration",
];

/** The media_* keys parseMediaOptions (StoryPlayer.svelte) consumes. */
const ORIGINAL_MEDIA_OPTION_TAGS = [
  "media_transition",
  "media_effect",
  "media_loop",
  "media_start",
  "media_end",
  "media_persistent",
  "media_threshold",
  "media_not",
  "media_from",
  "media_type",
  "media_fit",
  // ---- Additive 1.16: the reserved 1.0 name is now a search option ----
  "media_count",
];

const sorted = (values: Iterable<string>) => [...values].sort();

describe("inkTagRegistry derivations (zero behavior change vs pre-registry literals)", () => {
  it("PER_BEAT_TAGS matches the original literal set exactly", () => {
    expect(sorted(PER_BEAT_TAGS)).toEqual(sorted(ORIGINAL_PER_BEAT_TAGS));
  });

  it("EXPANDABLE_TAG_KEYS matches the original literal set exactly", () => {
    expect(sorted(EXPANDABLE_TAG_KEYS)).toEqual(sorted(ORIGINAL_EXPANDABLE_TAG_KEYS));
  });

  it("MEDIA_OPTION_TAGS matches parseMediaOptions' consumed keys exactly", () => {
    expect(sorted(MEDIA_OPTION_TAGS)).toEqual(sorted(ORIGINAL_MEDIA_OPTION_TAGS));
  });

  it("RESERVED_VAR_PREFIXES matches the frozen B6 list plus additive grows", () => {
    expect(RESERVED_VAR_PREFIXES).toEqual([
      "last_",
      "wheel_",
      "qte_",
      "media_playlist_",
      "_story_stat_",
      "_agentic_",
      // Additive 1.x grows (surface only ever GROWS):
      "_player_", // player-identity VARs (sanctioned names exempt below)
      // 2026-10-11 pre-2.0 namespace pass: every leading-underscore VAR is
      // framework space (metadata/identity names + _direction_<slot> exempt).
      // Must stay LAST so the specific prefixes above win the message.
      "_",
    ]);
  });

  it("every exempt/metadata name is underscore-led and passes reservedVarPrefixFor", () => {
    for (const { name } of STORY_METADATA_VARS) {
      expect(name.startsWith("_"), name).toBe(true);
      expect(reservedVarPrefixFor(name), name).toBeUndefined();
    }
    for (const name of RESERVED_PREFIX_EXEMPT_VARS) {
      expect(reservedVarPrefixFor(name), name).toBeUndefined();
    }
    expect(reservedVarPrefixFor("_direction_guard")).toBeUndefined();
    expect(reservedVarPrefixFor("_direction_")).toBe("_");
    expect(reservedVarPrefixFor("_my_flag")).toBe("_");
    expect(reservedVarPrefixFor("_player_mood")).toBe("_player_");
    expect(reservedVarPrefixFor("_agentic_theme")).toBe("_agentic_");
    expect(reservedVarPrefixFor("last_seen")).toBe("last_");
    expect(reservedVarPrefixFor("guard_mood")).toBeUndefined();
  });

  it("PLAYER_IDENTITY_VARS are all exempt sanctioned names under _player_", () => {
    for (const name of PLAYER_IDENTITY_VARS) {
      expect(name.startsWith("_player_")).toBe(true);
      expect(RESERVED_PREFIX_EXEMPT_VARS).toContain(name);
    }
  });

  it("TIMER_DURATION_PRESETS matches timer.ts presets", () => {
    expect(TIMER_DURATION_PRESETS).toEqual([
      "very_short",
      "short",
      "medium",
      "long",
      "very_long",
      "marathon",
    ]);
  });
});

describe("registry invariants", () => {
  it("per-beat clearedBy implies per-beat lifecycle for implemented tags", () => {
    for (const [key, entry] of Object.entries(TAG_REGISTRY)) {
      if (entry.status !== "implemented") continue;
      if (entry.clearedBy === "beatSet" || entry.clearedBy === "mediaHandler") {
        expect(entry.lifecycle, `${key} clearedBy/lifecycle mismatch`).toBe("per-beat");
      } else {
        expect(entry.lifecycle, `${key} clearedBy/lifecycle mismatch`).toBe("sticky");
      }
    }
  });

  it("no reserved tag participates in per-beat clearing (behavior-neutral)", () => {
    for (const [key, entry] of Object.entries(TAG_REGISTRY)) {
      if (entry.status === "reserved") {
        expect(entry.clearedBy, `${key} must not be beatSet-cleared`).not.toBe("beatSet");
      }
    }
  });

  it("isKnownTag matches exact keys and family members, rejects others", () => {
    expect(isKnownTag("beat")).toBe(true);
    expect(isKnownTag("scene")).toBe(true); // reserved names are known
    expect(isKnownTag("beat_guard")).toBe(true);
    expect(isKnownTag("direction_prisoner_a")).toBe(true);
    expect(isKnownTag("interjection_topics_sarah")).toBe(true);
    expect(isKnownTag("beat_")).toBe(false); // bare prefix is not a member
    expect(isKnownTag("beats_per_minute")).toBe(false);
    expect(isKnownTag("totally_made_up")).toBe(false);
  });

  it("getTagEntry resolves families to the family entry", () => {
    expect(getTagEntry("direction_guard")?.lifecycle).toBe("sticky");
    expect(getTagEntry("beat_guard")?.clearedBy).toBe("beatSet");
    expect(getTagEntry("nope")).toBeUndefined();
  });

  it("family prefixes are unique and non-overlapping with registry keys", () => {
    const prefixes = TAG_FAMILIES.map((f) => f.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const prefix of prefixes) {
      expect(prefix in TAG_REGISTRY, `bare family prefix ${prefix} must not be a tag`).toBe(false);
    }
  });

  it("the x_ author-tag namespace is never framework surface", () => {
    expect(AUTHOR_TAG_PREFIX).toBe("x_");
    for (const key of Object.keys(TAG_REGISTRY)) {
      expect(key.startsWith(AUTHOR_TAG_PREFIX), key).toBe(false);
    }
    for (const f of TAG_FAMILIES) {
      expect(f.prefix.startsWith(AUTHOR_TAG_PREFIX), f.prefix).toBe(false);
    }
    expect(RESERVED_TAG_PREFIXES.some((p) => p.startsWith(AUTHOR_TAG_PREFIX))).toBe(false);
  });

  it("every framework/reserved external sits under a family prefix or is a frozen pre-2.0 bare name", () => {
    // Future externals may ONLY be added under a family prefix (or game_).
    // The bare names below predate the rule and are frozen as-is; this list
    // must never grow.
    const FROZEN_BARE_NAMES = [
      "media", "clear_media", "wait_for_input", "haptic", "region", "region_pos",
    ];
    const families = [...RESERVED_EXTERNAL_FAMILY_PREFIXES, ...RESERVED_EXTERNAL_PREFIXES];
    for (const { name } of [...FRAMEWORK_EXTERNALS, ...RESERVED_FUTURE_EXTERNALS]) {
      if (FROZEN_BARE_NAMES.includes(name)) continue;
      expect(families.some((p) => name.startsWith(p)), name).toBe(true);
    }
  });

  it("SLOT_VARS is the frozen per-slot set (never grows after 2.0)", () => {
    expect(SLOT_VARS.map((v) => `${v.kind}:${v.suffix}`)).toEqual([
      "injected:", "injected:_name",
      "injected:_outfit", "injected:_outfit_label", "injected:_outfit_folder",
      "injected:_outfit_index", "injected:_outfit_count",
      "injected:_outfit_at_start", "injected:_outfit_at_end",
      "injected:_outfit_has_transition",
      "injected:_request_outcome", "injected:_request_outfit",
      "injected:_request_label", "injected:_request_reason", "injected:_request_desc",
      "opt-in:_standing", "opt-in:_willing", "opt-in:_familiar", "opt-in:_memory_count",
    ]);
  });
});

describe("module init order", () => {
  it("registry loads cleanly when imported first (re-export cycle guard)", async () => {
    // This test file imports inkTagRegistry before anything imports
    // inkPreprocessor, so reaching here proves module evaluation didn't hit
    // the ESM TDZ. Also verify the re-exported bindings resolve at call time.
    const mod = await import("./inkTagRegistry");
    expect(mod.FRAMEWORK_EXTERNALS.length).toBeGreaterThan(0);
    expect(mod.FRAMEWORK_RESULT_VARS.length).toBeGreaterThan(0);
  });
});
