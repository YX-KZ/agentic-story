/**
 * Dialogue wheel — types, defaults, validation, segment assembly, geometry.
 *
 * Authors declare named wheel presets in a `/* WHEELS: *\/` header block
 * (parsed by inkPreprocessor, same pattern as `/* THEMES: *\/`) and apply one
 * with the `# wheel: name` tag. A preset is STICKY GLOBAL: it applies from
 * the tag onward and survives knot changes until the next `# wheel:` tag; an
 * EMPTY `# wheel:` resets to the zero-effort auto default. Inline `wheel_*`
 * tags override individual properties for that beat only. Agentic Ink 1.2.
 *
 * Position values are the ONE place quoting matters: a quoted value is said
 * verbatim; an unquoted value is a hint the LLM writes the line from, in the
 * player's voice.
 *
 * This module is PURE (no DOM, no Svelte, no Tauri) so it is unit-testable in
 * isolation. LLM calls, Bridge traffic, and rendering live in the callers.
 */

// ── Positions & angles ──────────────────────────────────────────────────────

/** The 8 wheel positions — byte-identical to the `wheel_<position>` tag
 *  suffixes and the `# wheel_slot:` enum, so block properties, inline tags,
 *  and choice pins share one vocabulary. */
export const WHEEL_POSITION_KEYS = [
  "up",
  "up_right",
  "right",
  "down_right",
  "down",
  "down_left",
  "left",
  "up_left",
] as const;
export type WheelPosition = (typeof WHEEL_POSITION_KEYS)[number];

/** Preferred segment-center angles: 0° = right,
 *  counterclockwise-positive with 90° = up (math convention, y-up). */
export const WHEEL_POSITION_ANGLES: Record<WheelPosition, number> = {
  right: 0,
  up_right: 45,
  up: 90,
  up_left: 135,
  left: 180,
  down_left: 225,
  down: 270,
  down_right: 315,
};

/** Deterministic no-LLM placement order for unpinned choices / HUD actions:
 *  cardinals clockwise from `right`, then diagonals. */
export const DETERMINISTIC_FILL_ORDER: readonly WheelPosition[] = [
  "right",
  "down",
  "left",
  "up",
  "up_right",
  "down_right",
  "down_left",
  "up_left",
];

// ── Spec types ──────────────────────────────────────────────────────────────

/** One authored position value. `verbatim: true` ⇔ the author quoted it. */
export interface WheelPositionSpec {
  text: string;
  verbatim: boolean;
}

/** Axis pole labels as [negative pole, positive pole] — x: [left, right],
 *  y: [bottom, top]. Authored as a comma pair: `x: Back off, Press`. */
export type WheelAxis = readonly [string, string];

/** One validated wheel preset. All fields optional — unset falls through to
 *  DEFAULT_WHEEL behavior (LLM auto-fill on default axes). */
export interface WheelSpec {
  x?: WheelAxis;
  y?: WheelAxis;
  positions: Partial<Record<WheelPosition, WheelPositionSpec>>;
  /** Emotional register hint for the LLM fill. */
  mood?: string;
  /** Free-form question-type hint (interrogation, smalltalk, locations…). */
  mode?: string;
  /** Topic hints — things already revealed in the story, never spoilers. */
  topics?: string[];
  /** Segment cap 2–8 (segments widen proportionally). */
  options?: number;
  /** No LLM fill: only concrete segments render. */
  static?: boolean;
  showAxes?: boolean;
  /** Sentiment tint on SAY segments (kind coloring is always on). */
  colorCode?: boolean;
}

/** Raw (unvalidated) map as parsed from the WHEELS block: name → key → value. */
export type RawWheelMap = Record<string, Record<string, string>>;

/** Validated map: name → WheelSpec. */
export type WheelMap = Record<string, WheelSpec>;

/** Property keys accepted inside a WHEELS block entry (authoring surface).
 *  The position keys double as inline-tag suffixes (`# wheel_up:` etc.). */
export const WHEEL_PROPERTY_KEYS = [
  "x",
  "y",
  ...WHEEL_POSITION_KEYS,
  "mood",
  "mode",
  "topics",
  "options",
  "static",
  "show_axes",
  "color_code",
] as const;
export type WheelPropertyKey = (typeof WHEEL_PROPERTY_KEYS)[number];

/**
 * The zero-effort default wheel: X = disagree↔agree,
 * Y = rude↔polite, nothing pinned — the LLM fills every position from beat
 * context. This is what plays when no WHEELS block / `# wheel:` tag exists,
 * and what an empty `# wheel:` resets to.
 */
export const DEFAULT_WHEEL: WheelSpec = {
  x: ["Disagree", "Agree"],
  y: ["Rude", "Polite"],
  positions: {},
};

export const WHEEL_OPTIONS_MIN = 2;
export const WHEEL_OPTIONS_MAX = 8;

// ── Validation (shared by resolveWheelMap + inkLint) ────────────────────────

export interface WheelValidationIssue {
  wheel: string;
  property: string;
  value: string;
  message: string;
}

const POSITION_KEY_SET = new Set<string>(WHEEL_POSITION_KEYS);

/** Parse a position value: surrounding straight quotes ⇒ verbatim line;
 *  anything else ⇒ LLM hint. A quoted empty string is invalid (caller). */
export function parseWheelPositionValue(value: string): WheelPositionSpec {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return { text: trimmed.slice(1, -1), verbatim: true };
  }
  return { text: trimmed, verbatim: false };
}

/** Parse a comma pole pair (`Back off, Press`). Null when not exactly two
 *  non-empty parts — pole labels cannot contain commas by design. */
export function parseAxisPair(value: string): WheelAxis | null {
  const parts = value.split(",").map((p) => p.trim());
  if (parts.length !== 2 || parts.some((p) => p.length === 0)) return null;
  return [parts[0], parts[1]];
}

type NormalizedWheelValue =
  | { kind: "axis"; axis: WheelAxis }
  | { kind: "position"; position: WheelPositionSpec }
  | { kind: "topics"; topics: string[] }
  | { kind: "number"; n: number }
  | { kind: "boolean"; b: boolean }
  | { kind: "text"; text: string };

/**
 * Validate one raw property value. Shared between resolveWheelMap (warn +
 * drop) and inkLint's checkWheelsBlock (warn, line-anchored). Also validates
 * the equivalent inline `wheel_*` tag values via validateWheelTagValue.
 */
export function validateWheelProperty(
  key: string,
  value: string
): { ok: true; normalized: NormalizedWheelValue } | { ok: false; message: string } {
  if (key === "x" || key === "y") {
    const axis = parseAxisPair(value);
    if (!axis) {
      return {
        ok: false,
        message:
          "expected a comma pole pair `NegPole, PosPole` (exactly two comma-separated labels; pole labels cannot contain commas)",
      };
    }
    return { ok: true, normalized: { kind: "axis", axis } };
  }
  if (POSITION_KEY_SET.has(key)) {
    const position = parseWheelPositionValue(value);
    if (!position.text) {
      return {
        ok: false,
        message: "expected content: a quoted line (said verbatim) or an unquoted LLM hint",
      };
    }
    return { ok: true, normalized: { kind: "position", position } };
  }
  switch (key as WheelPropertyKey) {
    case "mood":
    case "mode": {
      const text = value.trim();
      if (!text) return { ok: false, message: "expected a non-empty value" };
      return { ok: true, normalized: { kind: "text", text } };
    }
    case "topics": {
      const topics = value
        .split(",")
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      if (topics.length === 0) {
        return { ok: false, message: "expected a comma list of topic hints" };
      }
      return { ok: true, normalized: { kind: "topics", topics } };
    }
    case "options": {
      const n = parseInt(value.trim(), 10);
      if (
        !/^\d+$/.test(value.trim()) ||
        isNaN(n) ||
        n < WHEEL_OPTIONS_MIN ||
        n > WHEEL_OPTIONS_MAX
      ) {
        return {
          ok: false,
          message: `expected an integer ${WHEEL_OPTIONS_MIN}-${WHEEL_OPTIONS_MAX}`,
        };
      }
      return { ok: true, normalized: { kind: "number", n } };
    }
    case "static":
    case "show_axes":
    case "color_code": {
      const v = value.trim().toLowerCase();
      if (v !== "true" && v !== "false") {
        return { ok: false, message: "expected true or false" };
      }
      return { ok: true, normalized: { kind: "boolean", b: v === "true" } };
    }
    default:
      return {
        ok: false,
        message: `unknown wheel property. Allowed: ${WHEEL_PROPERTY_KEYS.join(", ")}`,
      };
  }
}

/** Apply one validated property onto a WheelSpec (mutates spec). */
function applyWheelProperty(spec: WheelSpec, key: string, normalized: NormalizedWheelValue): void {
  if (normalized.kind === "axis") {
    if (key === "x") spec.x = normalized.axis;
    else spec.y = normalized.axis;
    return;
  }
  if (normalized.kind === "position") {
    spec.positions[key as WheelPosition] = normalized.position;
    return;
  }
  if (normalized.kind === "topics") {
    spec.topics = normalized.topics;
    return;
  }
  if (normalized.kind === "number") {
    spec.options = normalized.n;
    return;
  }
  if (normalized.kind === "boolean") {
    if (key === "static") spec.static = normalized.b;
    else if (key === "show_axes") spec.showAxes = normalized.b;
    else spec.colorCode = normalized.b;
    return;
  }
  if (key === "mood") spec.mood = normalized.text;
  else spec.mode = normalized.text;
}

/**
 * Validate a raw declared map into a WheelMap. Invalid properties are dropped
 * (warn-and-play — the issue list is for the Transparency Pane); the preset
 * still applies with its valid properties.
 */
export function resolveWheelMap(declared: RawWheelMap | null | undefined): {
  wheels: WheelMap;
  issues: WheelValidationIssue[];
} {
  const wheels: WheelMap = {};
  const issues: WheelValidationIssue[] = [];
  if (!declared) return { wheels, issues };

  for (const [name, props] of Object.entries(declared)) {
    const spec: WheelSpec = { positions: {} };
    for (const [key, value] of Object.entries(props)) {
      const result = validateWheelProperty(key, value);
      if (!result.ok) {
        issues.push({ wheel: name, property: key, value, message: result.message });
        continue;
      }
      applyWheelProperty(spec, key, result.normalized);
    }
    wheels[name] = spec;
  }
  return { wheels, issues };
}

/** Hint (unquoted) positions declared on a `static: true` preset — they can
 *  never be realized (no LLM fill). Used by the lint and Transparency. */
export function staticHintConflicts(spec: WheelSpec): WheelPosition[] {
  if (!spec.static) return [];
  return WHEEL_POSITION_KEYS.filter((p) => {
    const pos = spec.positions[p];
    return pos !== undefined && !pos.verbatim;
  });
}

// ── Per-beat inline overrides ───────────────────────────────────────────────

/** Map an inline tag key (`wheel_up`, `wheel_x`, `wheel_static`, …) to its
 *  block property key, or null when the tag is not a wheel override (e.g.
 *  `wheel`, `wheel_slot`, `wheel_enabled` are not per-beat spec overrides). */
export function wheelTagToProperty(tagKey: string): WheelPropertyKey | null {
  if (!tagKey.startsWith("wheel_")) return null;
  const suffix = tagKey.slice("wheel_".length);
  return (WHEEL_PROPERTY_KEYS as readonly string[]).includes(suffix)
    ? (suffix as WheelPropertyKey)
    : null;
}

export interface WheelOverrideIssue {
  tag: string;
  value: string;
  message: string;
}

/**
 * Merge per-beat inline `wheel_*` tag values over a base preset, returning a
 * NEW spec for this beat only (the base preset is untouched — stickiness
 * belongs to the caller's state). `tags` is the parsed StoryTags-shaped
 * record; non-override keys are ignored.
 */
export function mergeWheelOverrides(
  base: WheelSpec,
  tags: Record<string, string | string[] | undefined>
): { spec: WheelSpec; issues: WheelOverrideIssue[] } {
  const spec: WheelSpec = {
    ...base,
    positions: { ...base.positions },
    topics: base.topics ? [...base.topics] : undefined,
  };
  const issues: WheelOverrideIssue[] = [];

  for (const [tagKey, raw] of Object.entries(tags)) {
    const property = wheelTagToProperty(tagKey);
    if (!property || raw === undefined) continue;
    // wheel_topics is an array-shaped comma-list tag; rejoin for validation.
    const value = Array.isArray(raw) ? raw.join(", ") : raw;
    const result = validateWheelProperty(property, value);
    if (!result.ok) {
      issues.push({ tag: tagKey, value, message: result.message });
      continue;
    }
    applyWheelProperty(spec, property, result.normalized);
  }
  return { spec, issues };
}

// ── Choice pins ─────────────────────────────────────────────────────────────

/**
 * Extract a `# wheel_slot:` pin from a choice's RAW tag strings (choice tags
 * never flow through parseTags — the engine surfaces them verbatim, e.g.
 * `"wheel_slot: right"`). First valid pin wins; malformed values are
 * reported so the caller can Transparency-warn.
 */
export function parseWheelSlotTag(rawChoiceTags: readonly string[]): {
  position: WheelPosition | null;
  invalid: string[];
} {
  const invalid: string[] = [];
  for (const raw of rawChoiceTags) {
    const colonIndex = raw.indexOf(":");
    const key = (colonIndex === -1 ? raw : raw.slice(0, colonIndex)).trim().toLowerCase();
    if (key !== "wheel_slot") continue;
    const value = (colonIndex === -1 ? "" : raw.slice(colonIndex + 1)).trim().toLowerCase();
    if (POSITION_KEY_SET.has(value)) {
      return { position: value as WheelPosition, invalid };
    }
    invalid.push(raw.trim());
  }
  return { position: null, invalid };
}

// ── Segment assembly ────────────────────────────────────────────────────────

export type WheelSegmentKind = "say" | "choice" | "hud";
export type WheelSegmentSource = "quoted" | "hint" | "llm" | "choice" | "hud";
export type WheelSentiment = "agree" | "disagree" | "neutral";
export const WHEEL_SENTIMENTS: readonly WheelSentiment[] = ["agree", "disagree", "neutral"];

export interface WheelSegment {
  position: WheelPosition;
  kind: WheelSegmentKind;
  text: string;
  source: WheelSegmentSource;
  /** Ink choice index — selection routes through selectChoice(). */
  choiceIndex?: number;
  /** HUD action id — selection routes through the HUD gate (`activateHud`). */
  hudActionId?: string;
  /** HUD segment whose button is cooling down — rendered dimmed. */
  unavailable?: boolean;
  /** LLM sentiment classification (say segments, when color_code). */
  sentiment?: WheelSentiment;
  /** Hint awaiting LLM realization (renders as placeholder until fill). */
  pendingFill?: boolean;
  /** Choice was deterministically placed — the LLM fill may relocate it. */
  autoPlaced?: boolean;
}

export interface WheelChoiceInput {
  index: number;
  text: string;
  /** Raw tag strings from StoryChoice.tags. */
  tags: readonly string[];
}

export interface WheelHudInput {
  id: string;
  label: string;
  /** Cooling down (`# hud_cooldown:`): still shown, dimmed; a press is
   *  refused by the HUD gate with the cooldown message. */
  unavailable?: boolean;
}

export interface AssembledWheel {
  segments: WheelSegment[];
  /** Free positions the LLM should invent say-lines for (empty when static). */
  fillPositions: WheelPosition[];
  /** Author-facing problems (position conflicts, dropped content). */
  warnings: string[];
}

/**
 * Should Ink choices appear as wheel segments right now? The wheel obeys the
 * SAME `# show_choices:` permission gate as the choice buttons (TextLayer's
 * choices block): with `after_max`, choices stay out of the wheel — the LLM
 * fill supplies dialogue say-lines for those positions instead — until the
 * exchange count unlocks them; `never` keeps them out entirely. Pure-choice
 * scenes (choices, no speaker/beat) always show, matching the buttons'
 * auto-show.
 */
export function choiceSegmentsPermitted(
  showChoices: "always" | "after_max" | "never",
  isPastMaxExchanges: boolean,
  isPureChoiceScene: boolean
): boolean {
  if (isPureChoiceScene) return true;
  if (showChoices === "always") return true;
  if (showChoices === "after_max") return isPastMaxExchanges;
  return false;
}

/**
 * Merge pinned choices, authored positions, unpinned choices, and HUD actions
 * into the final segment list. Order:
 *   1. pinned choices claim their positions (scene-moving beats preset prose);
 *   2. quoted + hint preset/inline positions claim theirs;
 *   3. unpinned choices take free positions (deterministic order — the LLM
 *      fill may relocate them later);
 *   4. HUD actions fill remaining free positions;
 *   5. leftover positions up to the options cap become LLM fill requests
 *      (skipped entirely when spec.static).
 * Over-subscription priority: pinned choices > quoted > hints > unpinned
 * choices > HUD > LLM fill.
 */
export function assembleWheelSegments(
  spec: WheelSpec,
  choices: readonly WheelChoiceInput[],
  hudActions: readonly WheelHudInput[]
): AssembledWheel {
  const warnings: string[] = [];
  const cap = Math.min(
    WHEEL_OPTIONS_MAX,
    Math.max(WHEEL_OPTIONS_MIN, spec.options ?? WHEEL_OPTIONS_MAX)
  );
  const claimed = new Map<WheelPosition, WheelSegment>();

  // 1. Pinned choices.
  const unpinned: WheelChoiceInput[] = [];
  for (const choice of choices) {
    const { position, invalid } = parseWheelSlotTag(choice.tags);
    for (const bad of invalid) {
      warnings.push(
        `choice "${choice.text}": ignoring malformed pin "# ${bad}" (expected one of: ${WHEEL_POSITION_KEYS.join(", ")})`
      );
    }
    if (!position) {
      unpinned.push(choice);
      continue;
    }
    const holder = claimed.get(position);
    if (holder) {
      warnings.push(
        `choice "${choice.text}": position "${position}" already pinned by choice "${holder.text}" — placing automatically instead`
      );
      unpinned.push(choice);
      continue;
    }
    claimed.set(position, {
      position,
      kind: "choice",
      text: choice.text,
      source: "choice",
      choiceIndex: choice.index,
    });
  }

  // 2. Authored positions (quoted verbatim / unquoted hints).
  for (const position of WHEEL_POSITION_KEYS) {
    const authored = spec.positions[position];
    if (!authored) continue;
    const holder = claimed.get(position);
    if (holder) {
      warnings.push(
        `authored position "${position}" is claimed by pinned choice "${holder.text}" — authored content dropped for this beat`
      );
      continue;
    }
    if (!authored.verbatim && spec.static) {
      warnings.push(
        `position "${position}" is an LLM hint but the wheel is static — hint cannot be realized, dropped`
      );
      continue;
    }
    claimed.set(position, {
      position,
      kind: "say",
      text: authored.text,
      source: authored.verbatim ? "quoted" : "hint",
      pendingFill: !authored.verbatim || undefined,
    });
  }

  // 3 + 4. Unpinned choices, then HUD actions, into free positions.
  const freePositions = () =>
    DETERMINISTIC_FILL_ORDER.filter((p) => !claimed.has(p) && claimed.size < cap);
  for (const choice of unpinned) {
    const free = freePositions();
    if (free.length === 0) {
      warnings.push(`no free wheel position for choice "${choice.text}" — it stays off-wheel`);
      continue;
    }
    claimed.set(free[0], {
      position: free[0],
      kind: "choice",
      text: choice.text,
      source: "choice",
      choiceIndex: choice.index,
      autoPlaced: true,
    });
  }
  for (const action of hudActions) {
    const free = freePositions();
    if (free.length === 0) break; // HUD actions still live in the HUD bar
    claimed.set(free[0], {
      position: free[0],
      kind: "hud",
      text: action.label,
      source: "hud",
      hudActionId: action.id,
      ...(action.unavailable ? { unavailable: true } : {}),
    });
  }

  // 5. LLM say-fill requests for what's left under the cap.
  const fillPositions: WheelPosition[] = spec.static
    ? []
    : DETERMINISTIC_FILL_ORDER.filter((p) => !claimed.has(p)).slice(
        0,
        Math.max(0, cap - claimed.size)
      );

  // Render order: by preferred angle so geometry is stable.
  const segments = [...claimed.values()].sort(
    (a, b) => WHEEL_POSITION_ANGLES[a.position] - WHEEL_POSITION_ANGLES[b.position]
  );
  return { segments, fillPositions, warnings };
}

/**
 * Materialize the declared fill slots as placeholder segments so the pie
 * geometry is FIXED from first render: every position the LLM will populate
 * renders as an unselectable "generating…" slot (empty text + pendingFill)
 * instead of popping in when the fill lands and re-slicing the wheel under
 * the player's aim. Pure — call while a fill is pending; once the fill
 * applies, placeholders that received text become real segments and unused
 * ones drop (one settle, no mid-generation jumps).
 */
export function withFillPlaceholders(assembled: AssembledWheel): AssembledWheel {
  if (assembled.fillPositions.length === 0) return assembled;
  const placeholders: WheelSegment[] = assembled.fillPositions.map((position) => ({
    position,
    kind: "say",
    text: "",
    source: "llm",
    pendingFill: true,
  }));
  const segments = [...assembled.segments, ...placeholders].sort(
    (a, b) => WHEEL_POSITION_ANGLES[a.position] - WHEEL_POSITION_ANGLES[b.position]
  );
  return { ...assembled, segments };
}

// ── LLM fill application (P5c) ──────────────────────────────────────────────

/** Parsed LLM fill: realized/invented say-lines and choice relocations.
 *  Produced by parseWheelFill (dialoguePrompt.ts); applied here. */
export interface WheelFillResult {
  fill: Array<{ position: WheelPosition; text: string; sentiment?: WheelSentiment }>;
  choices: Array<{ index: number; position: WheelPosition }>;
}

/**
 * Overlay an LLM fill onto an assembled wheel (pure — the caller re-renders
 * from the result):
 *  1. auto-placed choices relocate to the LLM's semantic position when the
 *     target is genuinely available (a fill position, or a slot another
 *     relocating choice is vacating — never a concrete segment's slot);
 *  2. hint segments (pendingFill) whose position received text are realized;
 *  3. remaining fill positions gain invented say segments (source 'llm').
 * Unused fill positions simply drop — the wheel renders what is concrete.
 */
export function applyWheelFill(
  assembled: AssembledWheel,
  result: WheelFillResult
): AssembledWheel {
  const byPosition = new Map<WheelPosition, WheelSegment>(
    assembled.segments.map((s) => [s.position, { ...s }])
  );
  const freePositions = new Set<WheelPosition>(assembled.fillPositions);

  // 1. Choice relocations, in the LLM's order. A move is honored only into
  // a currently-free position (a fill slot, or a slot an earlier relocation
  // vacated) — a target holding any concrete segment keeps the deterministic
  // placement instead. Misses are silent: placement is cosmetic, the choice
  // fires correctly wherever it sits.
  for (const { index, position } of result.choices) {
    const seg = [...byPosition.values()].find(
      (s) => s.kind === "choice" && s.choiceIndex === index && s.autoPlaced
    );
    if (!seg || seg.position === position) continue;
    if (!freePositions.has(position)) continue;
    byPosition.delete(seg.position);
    freePositions.add(seg.position);
    freePositions.delete(position);
    byPosition.set(position, { ...seg, position });
  }

  // 2 + 3. Say text: realize hints in place; invent lines on free positions.
  for (const { position, text, sentiment } of result.fill) {
    if (!text.trim()) continue;
    const existing = byPosition.get(position);
    if (existing) {
      if (existing.kind === "say" && existing.pendingFill) {
        byPosition.set(position, {
          ...existing,
          text: text.trim(),
          sentiment,
          pendingFill: undefined,
        });
      }
      continue;
    }
    if (!freePositions.has(position)) continue;
    freePositions.delete(position);
    byPosition.set(position, {
      position,
      kind: "say",
      text: text.trim(),
      source: "llm",
      sentiment,
    });
  }

  const segments = [...byPosition.values()].sort(
    (a, b) => WHEEL_POSITION_ANGLES[a.position] - WHEEL_POSITION_ANGLES[b.position]
  );
  return { segments, fillPositions: [], warnings: assembled.warnings };
}

// ── Geometry ────────────────────────────────────────────────────────────────

export interface WheelSegmentArc {
  position: WheelPosition;
  /** Segment-center angle, degrees, 0° = right, 90° = up (y-up math). */
  centerDeg: number;
  /** Angular extent, degrees (360 / segment count — proportional slices). */
  extentDeg: number;
}

/**
 * Proportional pie geometry (2 → 180° halves, 3 → 120°,
 * … 8 → 45°). Segments are ordered by their preferred position angle and
 * distributed evenly, anchored so the FIRST segment keeps its preferred
 * center — a left/right binary renders as two halves split by the vertical
 * axis.
 */
export function segmentGeometry(positions: readonly WheelPosition[]): WheelSegmentArc[] {
  if (positions.length === 0) return [];
  const sorted = [...positions].sort(
    (a, b) => WHEEL_POSITION_ANGLES[a] - WHEEL_POSITION_ANGLES[b]
  );
  const extentDeg = 360 / sorted.length;
  const anchor = WHEEL_POSITION_ANGLES[sorted[0]];
  return sorted.map((position, i) => ({
    position,
    centerDeg: (anchor + i * extentDeg) % 360,
    extentDeg,
  }));
}

// ── Render geometry + label layout (pure; the SVG lives in the component) ───

/**
 * Every number that decides how the wheel is DRAWN, in SVG user units against
 * the component's fixed `viewBox="-100 -100 200 200"`. Kept here rather than as
 * component consts so the layout maths is unit-testable and `/wheel-tester` can
 * drive every value live (that tester is how these defaults get dialed in).
 *
 * Because the viewBox is fixed, one user unit = containerPx / 200: sizing the
 * container scales the type for free. A 9-unit label is ~32 real px on a 712px
 * wheel (1080p controller) and ~64 px at 4K.
 */
export interface WheelGeometry {
  /** Outer pie radius. */
  outerR: number;
  /** Hub radius — the dead zone AND the full-text preview panel. */
  innerR: number;
  /** Angular gap cut between neighbouring wedges. */
  gapDeg: number;
  /** Inset held clear of the wedge edges when fitting a label. */
  padding: number;
  /** How far outward a tangential (up/down) wedge pushes its label, as a
   *  fraction of ring thickness — those wedges are chord-limited, and chords
   *  widen with radius. 0 = always mid-ring. */
  labelRadiusBias: number;
  /** Largest label type size, before the wide-wedge boost. */
  baseFontSize: number;
  /** Floor below which labels stop shrinking and start ellipsizing. */
  minFontSize: number;
  /** Most lines a label may wrap to before ellipsizing. */
  maxLines: number;
  /** Mean glyph advance ÷ font size. 0.55 suits the app's sans stack; the
   *  component refines it once per mount via getComputedTextLength(). */
  charAspect: number;
  /** Line advance ÷ font size. */
  lineHeightFactor: number;
  /** Corrects a wedge's BOUNDING box toward the largest box actually INSCRIBED
   *  in it. 0 on-axis (where the two coincide), full at 45°. */
  diagonalShrink: number;
  /** Segment-number radius, measured out from the hub edge. */
  numberRadiusOffset: number;
  /** Type multiplier at a 180° wedge (fewer segments, bigger text).
   *  Interpolated down to 1.0 at 45°. */
  wideWedgeBoost: number;
}

/**
 * Tuned on hardware via /wheel-tester (2026-08-04, 2149×1160, 603px wheel,
 * 3.02 px/unit, base label 21.1px) — not derived. Re-tune there rather than
 * nudging these by eye; "Copy values" emits this literal.
 */
export const DEFAULT_WHEEL_GEOMETRY: WheelGeometry = {
  outerR: 97,
  innerR: 34,
  gapDeg: 0.5,
  padding: 5.5,
  labelRadiusBias: 0.23,
  baseFontSize: 7,
  minFontSize: 2,
  maxLines: 4,
  charAspect: 0.48,
  lineHeightFactor: 1.27,
  diagonalShrink: 0,
  numberRadiusOffset: 4,
  wideWedgeBoost: 1.2,
};

/**
 * How long the wheel stays open with no input before collapsing back to its
 * hint state. Also tuned on hardware: long enough to read a wedge, short
 * enough that an abandoned wheel doesn't sit over the media.
 *
 * Governs MOUSE and CONTROLLER only — touch never idles out (a resting finger
 * is someone reading; touch closes when you let go). One definition, imported
 * by both the component default and /wheel-tester.
 */
export const DEFAULT_IDLE_COLLAPSE_MS = 2000;

/** A laid-out segment label: wrapped lines plus where to draw them. */
export interface WheelLabelLayout {
  /** Wrapped lines, already ellipsized if they didn't fit. Empty for no text. */
  lines: string[];
  /** Chosen type size, SVG user units. */
  fontSize: number;
  /** Line advance, SVG user units. */
  lineHeight: number;
  /** Block anchor (the `<text>` x/y; every `<tspan>` repeats x). */
  x: number;
  y: number;
  /** dy for the FIRST tspan — centres the block vertically on (x, y) and
   *  corrects for the baseline, so no dominant-baseline is needed. */
  firstDy: number;
  /** True when the text didn't fit even at minFontSize × maxLines, i.e. the
   *  hub preview is carrying the real content. */
  truncated: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Greedy word wrap to a character budget. Words longer than the budget are
 * hard-split rather than allowed to overflow their wedge.
 */
function wrapToBudget(text: string, budget: number): string[] {
  if (budget < 1) return [text];
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let w = word;
    // A single over-long word (URL, unbroken name) is chopped to fit.
    while (w.length > budget) {
      if (line) {
        lines.push(line);
        line = "";
      }
      lines.push(w.slice(0, budget));
      w = w.slice(budget);
    }
    if (!line) line = w;
    else if (line.length + 1 + w.length <= budget) line = `${line} ${w}`;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Fit a segment's text inside its wedge — the responsive-sizing ladder,
 * implemented. Tries progressively smaller type against progressively more
 * lines and returns the first combination that fits; failing that, wraps at
 * `minFontSize`, keeps `maxLines`, and ellipsizes (the hub preview then shows
 * the full line).
 *
 * The naive approach — one chord at a fixed radius — doesn't work, because text
 * is drawn HORIZONTALLY while wedges point every direction. A `right` wedge
 * reads ALONG its radius (the whole ring thickness is usable width); an `up`
 * wedge reads ACROSS it and is chord-limited. So the usable box is built from
 * both extents, weighted by the wedge's direction.
 *
 * Pure and resolution-independent: everything is user units, so the same text
 * wraps identically at every wheel size.
 */
export function layoutSegmentLabel(
  text: string,
  arc: WheelSegmentArc,
  geom: WheelGeometry = DEFAULT_WHEEL_GEOMETRY
): WheelLabelLayout {
  const rad = (arc.centerDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));

  // Tangential wedges push outward, where their chord is wider — but never so
  // far that a multi-line block would hang past the rim (the push is applied
  // before the line count is known, so the clamp happens per tier below).
  const rMid = (geom.innerR + geom.outerR) / 2;
  const pushedR = rMid + (geom.outerR - geom.innerR) * geom.labelRadiusBias * s;

  // Wider wedges get bigger type: 45° → ×1, 180° → ×wideWedgeBoost. The ladder
  // then steps down in even 12% rungs to minFontSize rather than a fixed set of
  // multipliers — with a boost applied, fixed multipliers leave a gap that drops
  // straight from "too big" to minFontSize, ellipsizing text that would have fit
  // one rung down.
  const boost =
    1 + (geom.wideWedgeBoost - 1) * clamp((arc.extentDeg - 45) / 135, 0, 1);
  const tiers: number[] = [];
  for (
    let f = geom.baseFontSize * boost;
    f > geom.minFontSize && tiers.length < 24;
    f *= 0.88
  ) {
    tiers.push(f);
  }
  tiers.push(geom.minFontSize);

  const at = (labelR: number): [number, number] => [
    labelR * Math.cos(rad),
    -labelR * Math.sin(rad),
  ];

  const trimmed = text.trim();
  if (!trimmed) {
    const fontSize = tiers[0];
    const [x, y] = at(pushedR);
    return {
      lines: [],
      fontSize,
      lineHeight: fontSize * geom.lineHeightFactor,
      x,
      y,
      firstDy: 0,
      truncated: false,
    };
  }

  // Usable half-extents for an n-line block. `halfRadial` is how far the block
  // may reach in/out along the radius; `halfTang` is half the chord at the
  // block's innermost edge (the tightest point). Direction mixes them into
  // width/height; `shrink` walks the bounding box in toward the inscribed one
  // for diagonals, where the two diverge most.
  //
  // The outward push is CLAMPED here rather than up front: how far a block may
  // sit from center depends on how tall it is, which isn't known until a tier
  // is chosen. Without this an `up` wedge's 3-line block hung past the rim.
  const shrink = 1 - geom.diagonalShrink * 2 * c * s;
  const box = (lineHeight: number, n: number) => {
    const blockHalf = (n * lineHeight) / 2;
    const lo = geom.innerR + blockHalf + geom.padding;
    const hi = geom.outerR - blockHalf - geom.padding;
    const labelR = lo > hi ? (geom.innerR + geom.outerR) / 2 : clamp(pushedR, lo, hi);
    const halfRadial =
      Math.min(labelR - geom.innerR, geom.outerR - labelR) - geom.padding;
    const innerEdge = Math.max(geom.innerR, labelR - blockHalf);
    const halfTang =
      innerEdge * Math.sin((arc.extentDeg * Math.PI) / 360) - geom.padding;
    return {
      labelR,
      halfW: Math.max(0, (c * halfRadial + s * halfTang) * shrink),
      halfH: Math.max(0, (s * halfRadial + c * halfTang) * shrink),
    };
  };

  for (const fontSize of tiers) {
    const lineHeight = fontSize * geom.lineHeightFactor;
    for (let n = 1; n <= geom.maxLines; n++) {
      const { labelR, halfW, halfH } = box(lineHeight, n);
      const budget = Math.floor((2 * halfW) / (fontSize * geom.charAspect));
      if (budget < 1) continue;
      const lines = wrapToBudget(trimmed, budget);
      if (lines.length <= n && n * lineHeight <= 2 * halfH) {
        // Re-clamp against the lines ACTUALLY produced: asking for n=3 and
        // getting 2 leaves the block shorter, so it may sit further out.
        const { labelR: finalR } = box(lineHeight, lines.length);
        const [x, y] = at(lines.length === n ? labelR : finalR);
        return {
          lines,
          fontSize,
          lineHeight,
          x,
          y,
          firstDy: -((lines.length - 1) / 2) * lineHeight + 0.35 * fontSize,
          truncated: false,
        };
      }
    }
  }

  // Nothing fit — smallest type, most lines, ellipsize the last one.
  const fontSize = geom.minFontSize;
  const lineHeight = fontSize * geom.lineHeightFactor;
  const { halfW } = box(lineHeight, geom.maxLines);
  const budget = Math.max(1, Math.floor((2 * halfW) / (fontSize * geom.charAspect)));
  const lines = wrapToBudget(trimmed, budget).slice(0, geom.maxLines);
  const last = lines[lines.length - 1] ?? "";
  lines[lines.length - 1] =
    last.length >= budget ? `${last.slice(0, Math.max(0, budget - 1))}…` : `${last}…`;
  const [x, y] = at(box(lineHeight, lines.length).labelR);
  return {
    lines,
    fontSize,
    lineHeight,
    x,
    y,
    firstDy: -((lines.length - 1) / 2) * lineHeight + 0.35 * fontSize,
    truncated: true,
  };
}

/**
 * Radius, in CSS px, of the wheel's dead zone at a given rendered size —
 * i.e. the DRAWN hub. A fixed pixel value stops matching the moment the wheel
 * is resized (28px was ~16% of the old 340px wheel and under 4% of a 712px
 * one), so every consumer derives it from the same fraction. Floored so a
 * tiny/collapsed wheel still has a usable cancel target.
 */
export function wheelDeadZonePx(
  wheelPx: number,
  geom: WheelGeometry = DEFAULT_WHEEL_GEOMETRY
): number {
  return Math.max(24, (wheelPx * geom.innerR) / 200);
}

/**
 * One touch-drag session against the wheel. Built by `beginWheelDrag` and read
 * by `wheelDragHighlight` so the long-press-summon flow has exactly ONE
 * implementation — StoryPlayer and /wheel-tester both drive it rather than
 * each re-deriving the clamp, the two gates and the dead zone.
 */
export interface WheelDrag {
  /** Raw touch-down point — origin of the "has the finger moved?" gate. */
  start: { x: number; y: number };
  /** Clamped visual center: where the wheel DRAWS and where aim is measured. */
  anchor: { x: number; y: number };
  /** Dead-zone radius in px for this rendered size. */
  deadZonePx: number;
  /** Outer rim radius in px. Past it is blank space, not a selection. */
  outerPx: number;
}

export function beginWheelDrag(
  point: { x: number; y: number },
  wheelPx: number,
  bounds: { width: number; height: number },
  geom: WheelGeometry = DEFAULT_WHEEL_GEOMETRY,
  marginPx = 8
): WheelDrag {
  return {
    start: { x: point.x, y: point.y },
    anchor: clampWheelAnchor(point, wheelPx, bounds, marginPx),
    deadZonePx: wheelDeadZonePx(wheelPx, geom),
    outerPx: (wheelPx * geom.outerR) / 200,
  };
}

/**
 * The aimed segment for the current finger position, or null for "no
 * selection". TWO gates, both required:
 *
 *  1. The finger must have MOVED past the dead zone from where it went down —
 *     otherwise a press near a screen edge, where the wheel is clamped away
 *     from the finger, would highlight a wedge before the player aimed at all.
 *  2. It must be INSIDE THE RING measured from the wheel's VISIBLE center —
 *     aim has to agree with what's on screen, not with the raw touch point, or
 *     the highlight disagrees with the direction the player sees. Inside the
 *     hub and beyond the rim are both blank: no selection. (Radial menus often
 *     let a far-flung finger keep the wedge in that direction; here the rim is
 *     a real edge, so releasing on empty background cancels — which is the only
 *     way to back out besides the hub.)
 */
export function wheelDragHighlight(
  drag: WheelDrag,
  point: { x: number; y: number },
  arcs: readonly WheelSegmentArc[]
): WheelPosition | null {
  if (Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < drag.deadZonePx) {
    return null;
  }
  const dx = point.x - drag.anchor.x;
  const dy = point.y - drag.anchor.y;
  const r = Math.hypot(dx, dy);
  if (r < drag.deadZonePx || r > drag.outerPx) return null;
  // Screen coords are y-down like gamepad axes — stickAngleDeg fits both.
  return hitTestWheel(stickAngleDeg(dx, dy), 1, arcs, 0);
}

/**
 * Keep a touch-anchored wheel fully on screen. A long-press near an edge used
 * to put half the wheel (and its preview) outside the player; this pulls the
 * CENTER in so the whole circle fits. When the wheel is wider than the bound
 * there's nothing to clamp to — centre on that axis rather than invert.
 *
 * Callers must use the clamped point as BOTH the visual anchor and the origin
 * of the aim maths, or the highlighted wedge stops matching the direction the
 * player sees.
 */
export function clampWheelAnchor(
  point: { x: number; y: number },
  wheelPx: number,
  bounds: { width: number; height: number },
  marginPx = 8
): { x: number; y: number } {
  const half = wheelPx / 2;
  const axis = (v: number, bound: number) => {
    const lo = half + marginPx;
    const hi = bound - half - marginPx;
    return lo > hi ? bound / 2 : clamp(v, lo, hi);
  };
  return { x: axis(point.x, bounds.width), y: axis(point.y, bounds.height) };
}

// ── Controller stick math (pure; the poll loop lives in the component) ──────

/** Left-stick magnitude 0..~1.41 (callers clamp/threshold). */
export function stickMagnitude(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}

/**
 * Stick angle in wheel convention (0° = right, 90° = up). Pass RAW Gamepad
 * axes — the API's y axis is positive-DOWN, inverted here.
 */
export function stickAngleDeg(x: number, y: number): number {
  const deg = (Math.atan2(-y, x) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/**
 * Hit-test an angle against the wheel arcs. Returns the arc whose angular
 * span contains the angle, or null below the dead-zone magnitude.
 */
export function hitTestWheel(
  angleDeg: number,
  magnitude: number,
  arcs: readonly WheelSegmentArc[],
  deadZone = 0.35
): WheelPosition | null {
  if (magnitude < deadZone || arcs.length === 0) return null;
  const angle = ((angleDeg % 360) + 360) % 360;
  for (const arc of arcs) {
    const half = arc.extentDeg / 2;
    let delta = Math.abs(angle - arc.centerDeg);
    if (delta > 180) delta = 360 - delta;
    if (delta <= half) return arc.position;
  }
  // Angles exactly on a shared boundary can miss both neighbors to floating
  // point — fall back to the nearest center.
  let best: WheelSegmentArc = arcs[0];
  let bestDelta = Infinity;
  for (const arc of arcs) {
    let delta = Math.abs(angle - arc.centerDeg);
    if (delta > 180) delta = 360 - delta;
    if (delta < bestDelta) {
      bestDelta = delta;
      best = arc;
    }
  }
  return best.position;
}
