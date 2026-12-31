/**
 * Central Ink API registry — the single source of truth for the Agentic Ink
 * 1.0 surface: every tag, dynamic tag family, reserved name, and value
 * grammar. `PER_BEAT_TAGS`, `EXPANDABLE_TAG_KEYS`, `StoryTags`, and the
 * media-option key set are all DERIVED from these tables; the generated
 * `INK_REFERENCE.md` is rendered from them too.
 *
 * 1.0 contract: this surface only ever GROWS. Entries are never removed or
 * behavior-adjusted after 1.0 ships; `status: 'reserved'` freezes a name and
 * its value grammar now so implementing it later is purely additive.
 *
 * Module rules:
 * - Data + pure functions ONLY. No Svelte imports, no side effects.
 * - This module re-exports FRAMEWORK_EXTERNALS / FRAMEWORK_RESULT_VARS from
 *   inkPreprocessor.ts, and inkPreprocessor.ts imports the reserved lists
 *   below. That cycle is legal in ESM only because neither module READS the
 *   other's bindings during module evaluation (top-level) — reads happen
 *   inside function bodies. Never read a re-exported binding at top level.
 */

// ── Value grammar ───────────────────────────────────────────────────────────

/**
 * Frozen 1.0 grammar kinds (see INK_EXTENSIONS.md "Grammar rules"):
 * - Tag durations are SECONDS (or a named preset); function args are ms.
 *   Unit suffixes (`10s`, `500ms`) are lint errors.
 * - Booleans: canonical `true|false`; a bare valueless tag ≡ `true`.
 * - Comma lists: trim tokens, drop empties (the `# room:` behavior).
 * - One value per tag; options ride companion tags (the `media_*` pattern).
 * - Delta expressions: `('+'|'-'|'=')(N | NdM | ran(a,b))`. `# stat:` (and the
 *   stat() function, which shares parseDelta) implements the full grammar;
 *   `# outfit_series:` accepts only the plain forms (+N / -N / absolute N).
 */
export type ValueGrammar =
  | { readonly kind: "prose" }
  | {
      readonly kind: "enum";
      readonly values: readonly string[];
      /** Enum values whose NAME is frozen but whose behavior is not built. */
      readonly reservedValues?: readonly string[];
    }
  | { readonly kind: "boolean" }
  | {
      readonly kind: "number";
      readonly integer?: boolean;
      readonly min?: number;
      readonly max?: number;
    }
  /** Plain number of seconds OR a TIMER_DURATION_PRESETS name. */
  | { readonly kind: "seconds" }
  | { readonly kind: "comma-list" }
  | { readonly kind: "divert" } // "-> knot_name"
  | { readonly kind: "compound"; readonly pattern: string }
  | { readonly kind: "delta-expr" }
  | { readonly kind: "flag" }; // valueless tag (parseTags stores "true")

export type TagStatus = "implemented" | "reserved" | "deprecated-alias";
export type TagLifecycle = "per-beat" | "sticky";

/**
 * Which clearing mechanism owns the tag — this drives the PER_BEAT_TAGS
 * derivation:
 * - 'beatSet':      member of PER_BEAT_TAGS; cleared by clearPerBeatTags()
 *                   after every continue().
 * - 'mediaHandler': media_* option consumed by the media() handler via
 *                   clearTagsByPrefix('media_') AFTER per-beat clearing —
 *                   the handler runs async, so beatSet clearing would drop
 *                   the options before it could read them.
 * - 'knot':         sticky; persists within a knot until overridden, cleared
 *                   on knot change.
 */
export type TagClearedBy = "beatSet" | "mediaHandler" | "knot";

export interface TagEntry {
  readonly lifecycle: TagLifecycle;
  readonly clearedBy: TagClearedBy;
  /** Member of EXPANDABLE_TAG_KEYS — $var$ patterns expanded after parsing. */
  readonly expandable?: true;
  /** Accumulator key written by parseTags, never authored directly. */
  readonly internal?: true;
  /** StoryTags value shape is string[] instead of string. */
  readonly array?: true;
  /** Field name in StoryPlayer's MediaOptions that consumes this tag. */
  readonly mediaOption?: string;
  readonly value: ValueGrammar;
  readonly status: TagStatus;
  /** First public API version carrying this entry: "2.0" for the baseline,
   *  later additive minors "2.1"… (the 1.x labels were the 2.0 beta). */
  readonly since: string;
  readonly doc: string;
}

/** Reserved `# outfit:` values with non-search meaning. `default` re-selects
 *  the character's declared default outfit; `none` un-wears the slot back to
 *  bare character-root media scope (the un-worn state at story start). */
export const OUTFIT_DEFAULT_VALUE = "default";
export const OUTFIT_NONE_VALUE = "none";

// ── Tag registry ────────────────────────────────────────────────────────────

export const TAG_REGISTRY = {
  // ---- Dialogue & scene (sticky) ----
  speaker: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Which character slot speaks the generated dialogue",
  },
  type: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "enum", values: ["conversation", "monologue"] },
    status: "implemented", since: "2.0",
    doc: "Dialogue mode for the scene (conversation rendering is frozen; alternatives ship as explicit opt-in)",
  },
  max_exchanges: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "compound", pattern: "N | infinite" },
    status: "implemented", since: "2.0",
    doc: "Exchanges before choices appear; 0 = speak once then stop",
  },
  max_statements: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "number", integer: true, min: 1, max: 30 }, status: "implemented", since: "2.0",
    doc: "Monologue: total statements for the beat (default 5; capped at 30). With # mark: lines and no tag, one statement per mark. Marks share the count: verbatim marks take exactly one, pinned marks ([statements: N]) take N, the rest is spread evenly with extras going to earlier marks",
  },
  max_interrupts: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "number", integer: true, min: 0 }, status: "implemented", since: "2.0",
    doc: "Monologue: how many times the player may interject (default 0 — no Interject box at all). Each interjection runs the # on_interrupt: lane; spent budget hides the box again",
  },
  words: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "number", integer: true, min: 1 }, status: "implemented", since: "2.0",
    doc: "Monologue: soft target words per statement ('about N'); a # mark: [words: N] overrides it for that mark's statements. Absent → 2–4 sentences per statement",
  },
  gap: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "compound", pattern: "preset  — or —  N  (optionally followed by locked)" },
    status: "implemented", since: "2.0",
    doc: "Monologue: the wait between statements — a duration preset (very_short … marathon: the player's Settings → You → Timers range, a fresh draw per wait; the recommended form) or plain seconds when the story needs an exact time → the speech auto-plays with no tap (a gate: the next statement plays once the gap has elapsed AND it has been generated). A tap never hurries it (`locked` is accepted and adds nothing). After the last statement a monologue riding a `...` (the usual shape — always write it) waits for a tap, so the final line can be read; to cut a speech off on purpose (someone barges in), put a # timer: N -> knot on the monologue knot. Each wait runs as a standard story timer — the usual timer widget, styled by the # timer_* tags; # timer_visible: false hides it. Absent → tap-to-continue. A # mark: [hold: N] replaces the gap before that mark's first statement",
  },
  show_choices: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "enum", values: ["always", "after_max", "never"] },
    status: "implemented", since: "2.0",
    doc: "When Ink choices become visible during a conversation",
  },
  input: {
    lifecycle: "sticky", clearedBy: "knot",
    // "wheel_only" added in 1.2 (additive enum growth): wheel selection only,
    // free text hidden. Forces the wheel on even for text-mode users —
    // otherwise they would soft-lock with no input surface at all.
    value: { kind: "enum", values: ["blocked", "open", "wheel_only"] },
    status: "implemented", since: "2.0",
    doc: "Input availability: blocked, open, or wheel_only (wheel selection only; free text hidden; forces the wheel regardless of ui.input_method)",
  },
  room: {
    lifecycle: "sticky", clearedBy: "knot", expandable: true, array: true,
    value: { kind: "comma-list" }, status: "implemented", since: "2.0",
    doc: "Characters present in the scene; tokens may come from $var$s, empties dropped",
  },
  addressing: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "enum", values: ["locked"] }, status: "implemented", since: "2.0",
    doc: "Hide the recipient selector for scripted moments",
  },
  interjections: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "enum", values: ["on", "off"] }, status: "implemented", since: "2.0",
    doc: "Bystander interjections (enum, not a boolean; default on for 2+ character scenes)",
  },

  // ---- Memory (sticky unless noted) ----
  no_memory: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Skip memory storage AND retrieval (cutscenes/flashbacks) ≡ memory_scope: none + memory_store: off",
  },
  memory_scope: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "enum", values: ["open", "horizon", "story", "story_open", "none"] },
    status: "implemented", since: "2.0",
    doc: "Scene override of recall scope (default: _memory_scope VAR, else open)",
  },
  memory_store: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "enum", values: ["off"] }, status: "implemented", since: "2.0",
    doc: "Scene is not stored to memory; recall still works",
  },
  memory_horizon: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Write a playthrough-boundary signpost to all memory stores (fires once; place on a terminal knot)",
  },
  memory_event: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Authored salient memory in third person, dual-written to the story store and every character in # room: — place at victories/endings/climaxes; suppressed by # no_memory: / # memory_store: off",
  },
  memory_recall: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Pull a big memory into this beat: reserved values 'event' (the single latest authored # memory_event: note, pinned VERBATIM next to the scene direction), 'outcome' (latest ending/summary, compacted into character voice), 'random' (one random salient memory); anything else is a semantic query that only salient frames can anchor (scope limited by # memory_scope: — story = this story, open = any story)",
  },
  no_image_context: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Suppress the current image description from dialogue prompts",
  },

  // ---- Flow & beats (per-beat) ----
  beat: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Direction for one generated dialogue beat",
  },
  goal: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Conversation goal; goal detection scores progress toward it",
  },
  goal_choice: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "compound", pattern: "[Choice Text]" },
    status: "implemented", since: "2.0",
    doc: "Choice text revealed when the goal is reached",
  },
  after_exchanges: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "compound", pattern: "N -> knot_name" },
    status: "implemented", since: "2.0",
    doc: "Auto-divert after N exchanges",
  },
  exchanges_aware: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Tell the character, privately, how many tries the player has left in this conversation (from # max_exchanges: and # after_exchanges:), so the beat can make the count matter (\"clock's ticking — one more shot\"). The character only voices it when the beat says to. Ignored for infinite conversations",
  },
  on_reply: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "enum", values: ["decide"] }, status: "implemented", since: "2.0",
    doc: "Conversation: classify every line the player sends against this beat's # option: lines BEFORE the character answers. Each # option: is a goal the story is listening for. A winning option with `-> stitch` plays that stitch as the answer (its stats, media and beat); when the stitch diverts back to the conversation's own stitch the conversation RESUMES — no new opening line, the reply count carries on — so the player feels one continuous talk. A target in another knot leaves the conversation. A line that meets no goal (or an option with no divert) gets the character's ordinary reply",
  },
  input_var: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Ink VAR that also receives the player's next typed input in this scene (raw text; one capture per tag) — branch on it or feed it to $var$-expandable tags",
  },

  // ---- Monologue outline (per-beat; Agentic Ink 1.8) ----
  mark: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "compound", pattern: "direction [words: N, statements: N, hold: N]  — or —  \"verbatim line\" [hold: N]" },
    status: "implemented", since: "2.0",
    doc: "One mark the monologue must hit, in document order (theater: hit your marks). Repeatable — the lines accumulate for the beat and the speech covers them in sequence. A value wrapped in double quotes is printed verbatim as exactly one statement; the LLM writes into and out of it. Only a TRAILING [key: value, …] with the keys words / statements (pin this mark's share) / hold (seconds before this mark's first statement) is an override — any other bracket text, e.g. [[emphasis]], stays part of the mark",
  },
  _marks: {
    lifecycle: "per-beat", clearedBy: "beatSet", internal: true, array: true,
    value: { kind: "compound", pattern: "direction [key: value, …]" },
    status: "implemented", since: "2.0",
    doc: "parseTags accumulator for multiple # mark: tags in one beat",
  },
  on_goal: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "divert" }, status: "implemented", since: "2.0",
    doc: "Monologue: divert taken when a player interjection is judged to meet the beat's # goal: (the judge runs before the # on_interrupt: lane). Without # goal: it never fires",
  },
  on_interrupt: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "compound", pattern: "decide  — or —  -> knot  — or —  \"verbatim reply\"  — or —  direction for the reply" },
    status: "implemented", since: "2.0",
    doc: "Monologue: what a player interjection does (needs # max_interrupts: > 0). `decide` classifies the interjection against this beat's # option: lines and takes the winning option's divert; no verdict → the character acknowledges and the speech resumes (never a soft lock). `-> knot` leaves the monologue unconditionally. A double-quoted value is printed as the reply with no LLM call. Any other text directs the generated acknowledgment. Absent → a brief in-character acknowledgment, then the speech resumes",
  },

  // ---- Stats & scoring (per-beat) ----
  stat: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "compound", pattern: "slot, stat_name, <delta>" },
    status: "implemented", since: "2.0",
    doc: "Apply a stat delta via the Bridge API. Order: character SLOT first, then the stat name, then the delta. Delta grammar ('+'|'-'|'=')(N | NdM | ran(a,b)). stat_name may be a built-in (standing/willing, both −100…100) or any custom name you invent (e.g. drunkenness), stored on the character and floored at 0. Same name as the stat() reader function (tag writes, function reads).",
  },
  _stats: {
    lifecycle: "per-beat", clearedBy: "beatSet", internal: true, array: true,
    value: { kind: "compound", pattern: "slot, stat_name, <delta>" },
    status: "implemented", since: "2.0",
    doc: "parseTags accumulator for multiple # stat: tags in one beat",
  },
  llm_scoring: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Score the conversation once at its end",
  },
  score_hints: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Guidance for the scoring judge",
  },
  score_var: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Ink variable receiving the points score",
  },
  score_range: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "compound", pattern: "min-max" },
    status: "implemented", since: "2.0",
    doc: "Score bounds, e.g. 0-10",
  },
  standing_target: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Character slot receiving a judged standing delta at conversation end — separate from the points score, clamped to -5..+5, applied through the same pipeline as # stat:",
  },
  trait_observer: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Character slot that observes traits during scoring",
  },
  score_hidden: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Hide the score change from the player",
  },
  score_label: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Player-visible label for the score change",
  },

  // ---- Decisions (LLM classifier — per-beat) ----
  decide: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "LLM classifier: pick the best-matching # option: for this (usually $var$-expanded) input, then jump to that option's `-> knot` divert. Pair with one or more # option: lines. Add # decide_var: to also record the chosen label. Author on a tags-only logic knot that ends in a fallback divert — that divert is the no-verdict lane: empty input, an unparseable response, a timeout, or an LLM error all decline to jump (never a guessed option)",
  },
  decide_var: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Optional Ink VAR that records the label # decide: chose (for counting/display/reuse). Omit for the pure divert-routing case",
  },
  option: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "compound", pattern: "label, description  — or —  label, description -> knot" },
    status: "implemented", since: "2.0",
    doc: "A labeled choice for # decide: (or for a conversation's # on_reply: decide / a monologue's # on_interrupt: decide). First comma-field is the label; the rest is the description that guides the LLM; an optional trailing `-> knot` is where the classifier jumps if this option wins. Repeatable — multiple # option: lines accumulate for one classification",
  },
  _options: {
    lifecycle: "per-beat", clearedBy: "beatSet", internal: true, array: true,
    value: { kind: "compound", pattern: "label, description -> knot" },
    status: "implemented", since: "2.0",
    doc: "parseTags accumulator for multiple # option: tags in one beat",
  },

  // ---- Media (sticky selector + per-beat cycle directives) ----
  media: {
    lifecycle: "sticky", clearedBy: "knot", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Semantic media search / file selector. Dual door with the media() function. File form needs a supported extension (images png/jpg/jpeg/webp/gif/bmp/avif, video mp4/webm/mov); a named file that is missing, can't be decoded on this OS, or has an unsupported extension (svg/tiff/heic/jxl/mkv/…) shows a \"Can't find\" / \"Can't decode\" notice where the media would be; anything else is a semantic description. A bare file name is looked up in the speaker's scope first — worn outfit layer + story media, then the whole character + story media, then every loaded folder (shown with a \"found outside scope\" warning); duplicates in one tier prefer the exact-case spelling, then the more specific folder. A path with / is exact and literal: relative to the story folder (media/ is never implied — evidence/letter.png names the story's evidence/ folder, media/evidence/letter.png its media/evidence/ folder), then to the speaker's (or # media_from: slot's) character folder — never an ends-with match. Story media is every image/video anywhere in the story folder except its characters/ cast and the root thumbnail",
  },
  shot: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Pick the closest image from the speaker's worn outfit folder (their character folder when no outfit is worn) by comparing image captions with the local text-embedding model; an image without a caption is matched by its file name. The chat model picks only when the embedding model is unavailable. With a value: match that visual hint now. Bare / empty: match the moment automatically — a speaking beat defers and matches the character's just-generated line (tone/intensity), a non-speaking beat matches the beat text. There is no minimum score: the closest image is shown even when none fits well. The current image stays only when there is nothing to pick from or the pick fails. Runs after # media: on the same step, so the shot's image replaces that one",
  },
  media_per_line: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Every line a character speaks in this knot — the beat's opening line, each reply, interjections — re-picks the image to match the speaker's reaction: the reply's expression and private thought (the spoken line when those are missing) matched against image captions, the same matcher as a bare # shot: (no LLM call unless the embedding model is unavailable). The pool is the knot's # media: search playlist when there is one (30 hits unless # media_count: says otherwise, kept in CLIP order with no ranker call), else the speaker's worn outfit layer, else their character folder. There is no minimum score: the closest image is shown even when none fits well, and the current image stays only when there is nothing to pick from or the pick fails. A line superseded mid-reply never swaps late. The player's lines and monologue statements don't re-pick",
  },
  media_next: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "flag" }, status: "implemented", since: "2.0",
    doc: "Advance the media playlist (per-beat despite the media_ prefix — NOT consumed by the media() handler). Dual door with media_next(). With no active playlist, builds one from the speaker's active outfit layer folder, broadening to character + story media when that folder is empty",
  },
  media_prev: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "flag" }, status: "implemented", since: "2.0",
    doc: "Rewind the media playlist (per-beat despite the media_ prefix). Dual door with media_prev()",
  },
  media_random: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "flag" }, status: "implemented", since: "2.0",
    doc: "Show a RANDOM item from the media playlist, avoiding an immediate repeat when the pool holds 2+ items (per-beat despite the media_ prefix — NOT consumed by the media() handler). Dual door with media_random(). Draws from whatever pool is active — a # media: search's valid hits, or, when none exists (or right after an # outfit_transition), the speaker's outfit-layer folder rebuilt on demand, broadening to character + story media when that folder is empty",
  },

  // ---- Media options (companion tags consumed by the media() handler) ----
  media_transition: {
    lifecycle: "per-beat", clearedBy: "mediaHandler", mediaOption: "transition",
    value: { kind: "enum", values: ["fade", "slide_left", "slide_right", "slide_up", "slide_down"] },
    status: "implemented", since: "2.0",
    doc: "Transition into the new media",
  },
  media_effect: {
    lifecycle: "per-beat", clearedBy: "mediaHandler", mediaOption: "effect",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Visual effect on the media, as a list of presets separated by spaces or commas, each with an optional strength in parentheses: sepia, blur, grayscale, brightness, contrast, invert, saturate. A bare name uses its built-in strength (sepia(0.8), blur(3px), grayscale(1), brightness(1.3), contrast(1.5), invert(1), saturate(2)); blur takes a pixel length (unitless = px), the others a number or percentage. Effects stack in the written order — `grayscale blur(1px)` is the black-and-white, slightly soft flashback look. Unknown names and unreadable strengths are dropped with a Transparency warning",
  },
  media_loop: {
    lifecycle: "per-beat", clearedBy: "mediaHandler", mediaOption: "loop",
    value: { kind: "compound", pattern: "true | false | N" },
    status: "implemented", since: "2.0",
    doc: "Loop video playback (boolean or count)",
  },
  media_start: {
    lifecycle: "per-beat", clearedBy: "mediaHandler", mediaOption: "start",
    value: { kind: "compound", pattern: "m:ss" }, status: "implemented", since: "2.0",
    doc: "Video start time",
  },
  media_end: {
    lifecycle: "per-beat", clearedBy: "mediaHandler", mediaOption: "end",
    value: { kind: "compound", pattern: "m:ss" }, status: "implemented", since: "2.0",
    doc: "Video end time",
  },
  media_persistent: {
    lifecycle: "per-beat", clearedBy: "mediaHandler", mediaOption: "persistent",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Persistence mode toggle: true = media survives knot changes, false = restore the default clear-on-knot-change. While on, a description search that finds nothing keeps the current picture instead of showing the placeholder. Works standalone or alongside a media fire; clear_media() blanks the screen without changing the mode",
  },
  media_threshold: {
    lifecycle: "per-beat", clearedBy: "mediaHandler", mediaOption: "threshold",
    value: { kind: "number", min: 0, max: 1 }, status: "implemented", since: "2.0",
    doc: "Minimum raw CLIP cosine similarity to accept a match (no default; realistic values ~0.15–0.35). A pick below it counts as no match: the search broadens once to the wider scope (outfit layer → whole character) before showing the placeholder",
  },
  media_not: {
    lifecycle: "per-beat", clearedBy: "mediaHandler", expandable: true, mediaOption: "not",
    value: { kind: "comma-list" }, status: "implemented", since: "2.0",
    doc: "Exclusion terms for the media search",
  },
  media_from: {
    lifecycle: "per-beat", clearedBy: "mediaHandler", expandable: true, mediaOption: "from",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Restrict the search: 'story' (the whole story folder minus its characters/ cast), a story-relative subfolder taken literally from the story root (media/nature, not nature, for files in media/nature/), or a slot name (that character's images). Also scopes a named file: a bare name is looked up in that scope first, and a slot name points a path's character step at that slot's character",
  },
  media_type: {
    lifecycle: "per-beat", clearedBy: "mediaHandler", mediaOption: "type",
    value: { kind: "enum", values: ["photo", "video", "any"] },
    status: "implemented", since: "2.0",
    doc: "Restrict media kind for both the search result and the media_next/media_prev/media_random pool: photo = images only; video = videos only, ranked by their .txt sidecar and filename (videos are not in the image index); any (default) = a search finds photos, cycling uses both. No match of the requested kind shows the placeholder with a Transparency warning, never the other kind. An explicit filename is never filtered",
  },
  media_fit: {
    lifecycle: "per-beat", clearedBy: "mediaHandler", mediaOption: "fit",
    value: { kind: "enum", values: ["contain", "cover"] },
    status: "implemented", since: "2.0",
    doc: "Fullscreen fit mode: contain (letterboxed, default) or cover (fill, may crop)",
  },
  media_generate: {
    lifecycle: "per-beat", clearedBy: "mediaHandler",
    // Grammar revised boolean → enum on 2026-12-31, before the public 2.0.
    // No tag is NOT the same as `never`: an untagged search follows the
    // player's setting (off unless the player turns generation on).
    value: { kind: "enum", values: ["never", "fallback", "always"] },
    status: "reserved", since: "2.0",
    doc: "Reserved: whether this search may generate its picture — never (search only), fallback (search first, generate when nothing matches) or always (generate from the description). Without the tag the player's setting decides; generation always needs the player's opt-in. Tag only — no function form",
  },

  // ---- Timers ----
  timer: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "compound", pattern: "name | N -> knot_name" },
    status: "implemented", since: "2.0",
    doc: "Start a named timer, or a passive gate that diverts when it expires (`# timer: short -> knot`; prefer a length preset — the player's Settings → You → Timers range — over plain seconds). Knot-scoped by default: leaving the creating knot silently retires it (see timer_scope)",
  },
  timer_idle: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "compound", pattern: "N -> knot_name" },
    status: "implemented", since: "2.0",
    doc: "Silence clock: diverts after a quiet spell (a length preset — the player's range — or N seconds). Resets to full when the player types in the input or while the character is generating/revealing a reply; pauses (holds its value) in hidden-UI mode; ignores wheel aiming, mouse moves, and taps. Stitch-scoped by default (timer_scope overrides); honors all timer_* appearance tags and state controls",
  },
  timer_scope: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "enum", values: ["stitch", "knot", "story"] },
    status: "implemented", since: "2.0",
    doc: "Lifetime of timers created after this tag: auto-cancel silently on leaving the creating stitch/knot (default knot), or persist for the whole story. Passive gates are always knot-scoped; idle timers default to stitch scope",
  },
  timer_duration: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "seconds" }, status: "implemented", since: "2.0",
    doc: "Timer length: a named preset (very_short, short, medium, long, very_long, marathon — each a player-set range in Settings → You → Timers, a fresh draw per start; the recommended form) or plain seconds for an exact, story-stated time",
  },
  timer_fail: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "divert" }, status: "implemented", since: "2.0",
    doc: "Divert target when the timer expires",
  },
  timer_stop: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "flag" }, status: "implemented", since: "2.0",
    doc: "Kill all timers. Dual door with the timer_stop() function",
  },
  timer_style: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "enum", values: ["bar", "arc", "digital", "minimal", "hidden"] },
    status: "implemented", since: "2.0",
    doc: "Timer widget appearance",
  },
  timer_visible: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Show or hide the timer widget (including a monologue # gap: wait, which is a standard timer)",
  },
  timer_warning: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "seconds" }, status: "implemented", since: "2.0",
    doc: "Seconds remaining at which the timer enters its warning state",
  },
  timer_urgency: {
    lifecycle: "sticky", clearedBy: "knot",
    value: {
      kind: "enum",
      values: ["none", "color_shift", "pulse", "heartbeat"],
      reservedValues: ["accelerate"],
    },
    status: "implemented", since: "2.0",
    doc: "Escalation effect as time runs out (accelerate is reserved, not built)",
  },
  timer_position: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "enum", values: ["top", "bottom", "top_left", "top_right", "bottom_left", "bottom_right"] },
    status: "implemented", since: "2.0",
    doc: "Docked timer placement",
  },

  // ---- Metronome ----
  metronome_bpm: {
    lifecycle: "sticky", clearedBy: "knot", expandable: true,
    value: { kind: "number" }, status: "implemented", since: "2.0",
    doc: "Metronome tempo; starts the metronome when set",
  },
  metronome_sound: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "enum", values: ["click", "beep", "drum", "none"] },
    status: "implemented", since: "2.0",
    doc: "Metronome tick sound",
  },
  metronome_beats: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "number", integer: true }, status: "implemented", since: "2.0",
    doc: "Stop the metronome after N beats",
  },
  metronome_duration: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "seconds" }, status: "implemented", since: "2.0",
    doc: "Stop the metronome after N seconds",
  },
  metronome_stop: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "flag" }, status: "implemented", since: "2.0",
    doc: "Stop the metronome. Dual door with the metronome_stop() function",
  },

  // ---- QTE config (sticky) ----
  qte_attempts: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "number", integer: true }, status: "implemented", since: "2.0",
    doc: "Attempts allowed per QTE",
  },
  qte_time_penalty: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "seconds" }, status: "implemented", since: "2.0",
    doc: "Seconds removed from the timer per failed attempt",
  },
  qte_fail_effect: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "enum", values: ["none", "shake", "flash_red", "full"] },
    status: "implemented", since: "2.0",
    doc: "Screen feedback on a failed QTE attempt",
  },

  // ---- Audio ----
  sfx: {
    // NOTE: the old StoryTags comment claimed "per-beat, consumed", but sfx
    // has never been in PER_BEAT_TAGS nor prefix-cleared — it is sticky in
    // practice. Recorded as sticky to keep 1.0 behavior identical.
    lifecycle: "sticky", clearedBy: "knot", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Play a sound file, its path literal from the story folder (door.ogg sits at the story root; media/door.ogg in the story's media/ folder)",
  },

  // ---- HUD actions ----
  hud_action: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "compound", pattern: "id, Label, action_knot — or — id, Label, -> knot" },
    status: "implemented", since: "2.0",
    doc: "Declare a persistent HUD button (declared once; effect persists in HUD state). Third part: a sandboxed action knot (logic + ~ hud_route()), or `-> knot` to route the story there directly with no action knot",
  },
  _hud_actions: {
    lifecycle: "per-beat", clearedBy: "beatSet", internal: true, array: true,
    value: { kind: "compound", pattern: "id, Label, knot_name" },
    status: "implemented", since: "2.0",
    doc: "parseTags accumulator for multiple # hud_action: tags in one beat",
  },
  hud_disable: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Disable HUD actions by id — one id, or several as a comma list (`fire, scan`; several tags in one beat also add up)",
  },
  hud_enable: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Re-enable HUD actions by id — one id, or several as a comma list (`fire, scan`; several tags in one beat also add up)",
  },
  _hud_disables: {
    lifecycle: "per-beat", clearedBy: "beatSet", internal: true, array: true,
    value: { kind: "prose" },
    status: "implemented", since: "2.0",
    doc: "parseTags accumulator for multiple # hud_disable: tags in one beat",
  },
  _hud_enables: {
    lifecycle: "per-beat", clearedBy: "beatSet", internal: true, array: true,
    value: { kind: "prose" },
    status: "implemented", since: "2.0",
    doc: "parseTags accumulator for multiple # hud_enable: tags in one beat",
  },
  _hud_cooldowns: {
    lifecycle: "per-beat", clearedBy: "beatSet", internal: true, array: true,
    value: { kind: "compound", pattern: "id, seconds, message" },
    status: "implemented", since: "2.0",
    doc: "parseTags accumulator for multiple # hud_cooldown: tags in one beat",
  },
  hud_cooldown: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "compound", pattern: "id, seconds  — or —  id, seconds, message" },
    status: "implemented", since: "2.0",
    doc: "Lock a HUD button for N seconds after each successful press, so a chance action can't be spammed. The button sweeps back to full as it recharges; a press while it is locked does nothing and shows `available in X.X seconds` — or your message, where `[time]` is the seconds left (`Reactor cooling — [time]s`). The message is the last field and may contain commas. Runs on its own clock: not reset by knot changes, frozen while the game is paused, kept in saves",
  },
  hud_clear: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Remove all HUD actions",
  },
  hud_uses: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "compound", pattern: "id, count" },
    status: "implemented", since: "2.0",
    doc: "Set a per-scene use limit for a HUD action",
  },
  hud_output: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "enum", values: ["toast", "inline"] },
    status: "implemented", since: "2.0",
    doc: "Where HUD action result text appears",
  },

  // ---- Outfits (per-beat directives; the choice itself lives in VARs) ----
  outfit: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Semantic outfit search for the speaking character. A character starts UN-WORN (bare character-root media scope) until this fires — outfits are opt-in, not auto-applied. Two reserved values: `default` re-selects the character's declared default outfit; `none` un-wears back to the character-root scope",
  },
  outfit_for: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Character slot the outfit tags apply to. Target resolution: outfit_for → current speaker → the sole slot of a single-character story; unresolvable = Transparency warning, tag ignored",
  },
  outfit_not: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "comma-list" }, status: "implemented", since: "2.0",
    doc: "Exclusion terms for the outfit search",
  },
  outfit_request: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Resolve a free-text request that the story has already classified as belonging to this capability domain against the target character's outfits. Verdict written to <slot>_request_outcome (exact|substitute|unresolved) / <slot>_request_outfit (stable id) / <slot>_request_label (short human-facing outfit label, falling back to a humanized id) / <slot>_request_reason. exact/substitute AUTO-APPLY the winner and fall through; unresolved applies nothing and takes # on_unresolved: so the story can ask for clarification. Target resolution mirrors # outfit: (outfit_request_for → speaker → sole slot)",
  },
  outfit_request_for: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Character slot # outfit_request: applies to (mirrors # outfit_for:)",
  },
  on_unresolved: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "divert" }, status: "implemented", since: "2.0",
    doc: "Clarification divert taken when # outfit_request: returns `unresolved` because it cannot responsibly identify an exact or substitute option. exact/substitute ignore it and fall through",
  },
  outfit_menu: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Open a modal selection list of the target character's outfits — one row per outfit, a series outfit is ONE row (never its stages) — (label + fits/prompt description + square thumbnail) and wait for the player's pick. Value = overlay title (empty = default). No LLM call and NO auto-apply: the pick is written to <slot>_request_outcome (always `exact`) / <slot>_request_outfit / <slot>_request_label / <slot>_request_reason (empty) / <slot>_request_desc, then the story falls through to the knot's divert — read the VARs there (never in this knot), confirm with the player, and commit via `# outfit: $<slot>_request_outfit$` (a series starts at stage 1; the story advances stages). The menu is a mandatory pick (no dismiss); author any decline path as a choice on the confirmation knot. Belongs on a contentless logic knot (tags + divert). Target resolution mirrors # outfit: (outfit_menu_for → speaker → sole slot)",
  },
  outfit_menu_for: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Character slot # outfit_menu: applies to (mirrors # outfit_for:)",
  },
  outfit_series: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "delta-expr" }, status: "implemented", since: "2.0",
    doc: "Step (+N/-N) or set (absolute N) the outfit-series index — plain forms only, no dice/ran. Stages are the character's data (count and looks differ per character): advance relatively as the story moves on and branch on <slot>_outfit_index / _outfit_count / _outfit_at_end",
  },
  outfit_transition: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Knot-level: entering the knot auto-advances the target slot's series (+1, clamped) and plays it as a transition — one random image from the transition folder (<base>/t<N>) when it has images, else the whole knot is SKIPPED straight to its final divert (nothing inside runs). Value = target slot; bare form resolves speaker → sole slot. Never combine with # outfit_series",
  },
  _transition_exit: {
    lifecycle: "sticky", clearedBy: "knot", internal: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Preprocessor-injected skip target for a # outfit_transition knot (the knot's final unconditional divert). Never authored directly",
  },

  // ---- Themes (Agentic Ink 1.1) ----
  theme: {
    // Per-beat CLEARING, sticky-global EFFECT (the # hud_action pattern): the
    // tag is consumed once where it appears; the applied theme lives in
    // StoryPlayer state (mirrored to the injected _agentic_theme VAR for
    // save/restore) and survives knot changes until the next # theme: tag.
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Apply a named theme declared in the /* THEMES: */ header block. Sticky GLOBAL: stays active across knot changes until the next # theme: tag (never auto-cleared). Unknown names warn and play (current theme keeps). User settings override theme values (user > theme > app default)",
  },

  // ---- Dialogue wheel (Agentic Ink 1.2) ----
  wheel: {
    // Per-beat CLEARING, sticky-global EFFECT (the # theme: pattern): consumed
    // once where it appears; the applied preset lives in StoryPlayer state
    // (mirrored to the injected _agentic_wheel VAR for save/restore) and
    // survives knot changes until the next # wheel: tag.
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Apply a named wheel preset declared in the /* WHEELS: */ header block. Sticky GLOBAL: stays active until the next # wheel: tag. EMPTY value resets to the zero-effort auto default. Unknown names warn and play (current preset keeps)",
  },
  wheel_slot: {
    // Choice-line tag: read RAW from StoryChoice.tags (never flows through
    // parseTags/clearing — choice tags are surfaced verbatim by the engine).
    // Registry entry exists for lint + reference; lifecycle is nominal.
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: {
      kind: "enum",
      values: ["up", "up_right", "right", "down_right", "down", "down_left", "left", "up_left"],
    },
    status: "implemented", since: "2.0",
    doc: "Pin an Ink choice to a wheel position. Put it INSIDE the bracket (`* [Get in # wheel_slot: right]`) or on bare choice text — a tag AFTER `]` silently fails to attach (linted). Untagged choices are LLM-placed",
  },
  wheel_x: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "compound", pattern: "NegPole, PosPole" }, status: "implemented", since: "2.0",
    doc: "X-axis pole labels as a comma pair: left pole, right pole (e.g. `Back off, Press`)",
  },
  wheel_y: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "compound", pattern: "NegPole, PosPole" }, status: "implemented", since: "2.0",
    doc: "Y-axis pole labels as a comma pair: bottom pole, top pole (e.g. `Hostile, Sympathetic`)",
  },
  wheel_up: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Wheel position content: quoted = said verbatim, unquoted = LLM hint written in the player's voice",
  },
  wheel_up_right: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Wheel position content (see # wheel_up:)",
  },
  wheel_right: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Wheel position content (see # wheel_up:)",
  },
  wheel_down_right: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Wheel position content (see # wheel_up:)",
  },
  wheel_down: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Wheel position content (see # wheel_up:)",
  },
  wheel_down_left: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Wheel position content (see # wheel_up:)",
  },
  wheel_left: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Wheel position content (see # wheel_up:)",
  },
  wheel_up_left: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Wheel position content (see # wheel_up:)",
  },
  wheel_mood: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Emotional register hint for the LLM fill (e.g. tense, playful)",
  },
  wheel_mode: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Free-form question-type hint for the LLM fill (e.g. interrogation, smalltalk, locations)",
  },
  wheel_options: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "number", integer: true, min: 2, max: 8 }, status: "implemented", since: "2.0",
    doc: "Segment cap for this wheel (2-8); segments widen proportionally",
  },
  wheel_static: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "No LLM fill: only concrete segments render (quoted positions, pinned choices, HUD actions). Hint positions cannot be realized (linted)",
  },
  wheel_show_axes: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Show faint axis pole labels at the cardinal points",
  },
  wheel_color_code: {
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Sentiment tint on SAY segments (agree/disagree/neutral). Kind-based coloring of choice/HUD segments is always on and not affected",
  },
  wheel_enabled: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "boolean" }, status: "implemented", since: "2.0",
    doc: "Scene-scoped wheel off-switch (false = text input only for this knot)",
  },
  wheel_topics: {
    // Reserved early (name + comma-list grammar), implemented in the 2.0 beta.
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "comma-list" }, status: "implemented", since: "2.0",
    doc: "Topic hints for the LLM fill (things already revealed in the story, never spoilers)",
  },

  // ---- Reserved tags (name + grammar frozen; engine warns, does nothing) ----
  // For reserved tags, `lifecycle` records the FROZEN future intent while
  // `clearedBy` records today's reality: no clearing mechanism consumes them
  // (media_* prefixed ones excepted), so they sit in currentTags until the
  // knot changes. Wiring them into a clearing set when implemented is additive.
  scene: {
    lifecycle: "sticky", clearedBy: "knot", expandable: true,
    value: { kind: "prose" }, status: "reserved", since: "2.0",
    doc: "Reserved: scene metadata (today an inert organizational label)",
  },
  screen_effect: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "prose" }, status: "reserved", since: "2.0",
    doc: "Reserved: future screen effects (never bare # effect: — too close to # media_effect:)",
  },
  music: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "prose" }, status: "reserved", since: "2.0",
    doc: "Reserved: background music (not implemented yet)",
  },
  media_count: {
    lifecycle: "per-beat", clearedBy: "mediaHandler", mediaOption: "count",
    value: { kind: "number", integer: true, min: 1 }, status: "implemented", since: "2.0",
    doc: "Keep the top N hits of a # media: description search as the playlist instead of the default 7 (media_next / media_prev / media_random cycle them; # media_per_line: picks among them). Setting it switches the search to pool mode: the hits stay in CLIP score order and no ranker LLM call is made — # media_not: still runs its exclusion pass. The image shown is the top hit. Ignored by a named file",
  },
  media_zone: {
    lifecycle: "per-beat", clearedBy: "mediaHandler",
    value: { kind: "prose" }, status: "reserved", since: "2.0",
    doc: "Reserved: named video segment from a .zones.yaml sidecar",
  },
  voice: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "prose" }, status: "reserved", since: "2.0",
    doc: "Reserved: TTS voice selection (TTS default off)",
  },
  ambient: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "prose" }, status: "reserved", since: "2.0",
    doc: "Reserved: ambient sound bed",
  },
  audio_effect: {
    lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "prose" }, status: "reserved", since: "2.0",
    doc: "Reserved: audio bus effect preset",
  },
  haptic: {
    lifecycle: "per-beat", clearedBy: "knot",
    value: { kind: "enum", values: ["light", "medium", "heavy"] },
    status: "reserved", since: "2.0",
    doc: "Reserved: vibration feedback",
  },
  checkpoint_protected: {
    lifecycle: "per-beat", clearedBy: "knot",
    value: { kind: "boolean" }, status: "reserved", since: "2.0",
    doc: "Reserved: protected checkpoint",
  },

  // ---- Checkpoints & death (1.7) ----
  checkpoint: {
    // Reserved early (name + prose grammar), implemented in the 2.0 beta.
    // Deliberately
    // NOT expandable: the label's slug IS the checkpoint slot's identity
    // (checkpoint_<slug>), and $var$ expansion would fork one authored
    // checkpoint into per-cast slots, breaking the overwrite-on-reach
    // contract (any run reaching a checkpoint overwrites it).
    lifecycle: "per-beat", clearedBy: "beatSet",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Silently write/overwrite this story's checkpoint save slot at the first settle at/after this segment. Value = the checkpoint's label (chapter name), shown in the Continue dialog (chapter select), the Save/Load dialog, and the death screen. The label slugs to the slot name, so the same label always overwrites the same slot; keep labels unique per story. NOT $var$-expanded. The snapshot records the cast that reached it.",
  },
  death: {
    // Reserved early (name + prose grammar), implemented in the 2.0 beta.
    // Ships as a
    // TAG, not the design-era GAME.death() external (no game.js engine;
    // kwargs are impossible in Ink externals).
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Game over: the knot's prose plays first, then the death screen shows at the END settle (the death knot must end with -> END). Value = the death message (empty = \"You died.\"). Increments the permanent times_died STORY_STAT (story-wide + per-character run) immediately. The screen offers Continue-from-last-checkpoint (when one exists), Restart, and Quit; no completion is credited.",
  },
  death_hint: {
    lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Optional retry hint shown under the # death: message on the death screen (e.g. \"Try dodging left\"). Same segment as # death:; ignored without it.",
  },
} as const satisfies Record<string, TagEntry>;

type RegistryShape = typeof TAG_REGISTRY;
export type KnownTagKey = keyof RegistryShape;

// ── Dynamic tag families ────────────────────────────────────────────────────

export interface TagFamilyEntry extends TagEntry {
  /** Keys are matched as `${prefix}<slot>` with a non-empty suffix. */
  readonly prefix: string;
}

export const TAG_FAMILIES: readonly TagFamilyEntry[] = [
  {
    prefix: "beat_", lifecycle: "per-beat", clearedBy: "beatSet", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Per-slot turn-to direction (per-beat like # beat:; cleared by the beat_ prefix loop)",
  },
  {
    prefix: "direction_", lifecycle: "sticky", clearedBy: "knot", expandable: true,
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Per-slot sticky standing direction (a scene override of the story-scoped _direction_<slot> VAR)",
  },
  {
    prefix: "interjection_topics_", lifecycle: "sticky", clearedBy: "knot",
    value: { kind: "prose" }, status: "implemented", since: "2.0",
    doc: "Per-slot scene override of the character's interjection topics",
  },
];

/** True when a tag key is a registry entry or a dynamic-family member. */
export function isKnownTag(key: string): boolean {
  if (Object.prototype.hasOwnProperty.call(TAG_REGISTRY, key)) return true;
  return TAG_FAMILIES.some(
    (f) => key.startsWith(f.prefix) && key.length > f.prefix.length
  );
}

export function getTagEntry(key: string): TagEntry | undefined {
  if (Object.prototype.hasOwnProperty.call(TAG_REGISTRY, key)) {
    return TAG_REGISTRY[key as KnownTagKey];
  }
  return TAG_FAMILIES.find(
    (f) => key.startsWith(f.prefix) && key.length > f.prefix.length
  );
}

// ── Reserved namespaces (1.0 public API — see INK_REFERENCE.md appendix) ────

/**
 * EXTERNAL function names reserved for future framework features. Declaring
 * one in a story is a preprocessor error, exactly like FRAMEWORK_EXTERNALS —
 * implementing them later must not break any 1.0 story.
 */
export const RESERVED_FUTURE_EXTERNALS: ReadonlyArray<{ name: string; signature: string }> = [
  // Audio (planned surface, positional-args form).
  // Fade/crossfade durations are SECONDS, like every Ink time value over a
  // second.
  { name: "audio_music", signature: "audio_music(file, fade_in, loop)" },
  { name: "audio_sfx", signature: "audio_sfx(file)" },
  { name: "audio_fade_out", signature: "audio_fade_out(bus, duration)" },
  { name: "audio_stop", signature: "audio_stop(bus)" },
  { name: "audio_crossfade", signature: "audio_crossfade(file, duration)" },
  { name: "audio_effect", signature: "audio_effect(bus, preset)" },
  { name: "audio_clear_effect", signature: "audio_clear_effect(bus)" },
  // Input system (planned surface). `buttons` is ONE
  // comma-list string ("" = any button) — externals are never variadic.
  { name: "wait_for_input", signature: "wait_for_input(buttons)" },
  { name: "haptic", signature: "haptic(intensity)" },
  { name: "region", signature: "region(name)" },
  // Reserved 2026-10-11 (pre-2.0 namespace pass). region_pos positions a
  // region() on screen (coordinate space defined when built; name + arity
  // frozen). input_speech is the authored dictation prompt — today dictation
  // is a user-level input method with no Ink surface.
  { name: "region_pos", signature: "region_pos(name, x, y, w, h)" },
  { name: "input_speech", signature: "input_speech(prompt)" },
  // Media generation (the tag is the only writer door; no kwargs function form)
  { name: "media_generate", signature: "media_generate(prompt)" },
  { name: "media_generate_cancel", signature: "media_generate_cancel()" },
  // Screen effects deferred from the 1.1 batch (persistent fade state
  // interacts with saves). screen_shake and
  // screen_flash themselves shipped in 1.1 (FRAMEWORK_EXTERNALS).
  { name: "screen_fade", signature: "screen_fade(color, duration)" },
  { name: "screen_fade_in", signature: "screen_fade_in(duration)" },
  // Dialogue wheel (1.2): the wheel auto-appears at input time — no external
  // call is needed. Name frozen zero-arg in case a blocking form is ever
  // wanted; the doc-era kwargs form was impossible in Ink (positional-only).
  { name: "dialogue_wheel", signature: "dialogue_wheel()" },
];

/**
 * EXTERNAL name prefixes reserved wholesale (future game.js primitives).
 * Declaring an EXTERNAL — or defining an Ink `=== function ===` — under one
 * of these is a hard error.
 */
export const RESERVED_EXTERNAL_PREFIXES: readonly string[] = ["game_"];

/**
 * Framework function FAMILY prefixes (2026-10-11, pre-2.0 namespace pass).
 * Every future framework external is added under one of these (or under
 * `game_`) — never as a new bare name — so a 2.0 story can only collide with
 * a future name by using one of these prefixes itself. An author
 * `=== function x ===` or `EXTERNAL x` under a family prefix that is not
 * itself a framework name warns (`reserved-function-prefix`); exact
 * framework/reserved names are hard errors. Knot and stitch names are not
 * checked against the families (only against exact framework names).
 */
export const RESERVED_EXTERNAL_FAMILY_PREFIXES: readonly string[] = [
  "media_",
  "timer_",
  "metronome_",
  "pacing_",
  "qte_",
  "screen_",
  "audio_",
  "hud_",
  "dialogue_",
  "input_",
];

/**
 * Author-private tag namespace (2026-10-11). Tags whose key starts with `x_`
 * are guaranteed never to become framework tags: lint never warns "unknown
 * tag" for them and the runtime ignores them, so authors and tools can carry
 * their own annotations (`# x_todo: tighten this beat`). No TAG_REGISTRY
 * entry or family may ever start with this prefix (pinned by
 * inkTagRegistry.test.ts).
 */
export const AUTHOR_TAG_PREFIX = "x_";

/**
 * TAG key prefixes reserved wholesale for future feature families (dialogue
 * wheel, theming, audio, game.js). Using one warns "recognized, not built"
 * rather than "unknown tag" — the whole namespace is frozen, not just the
 * names the design docs happen to mention today.
 */
export const RESERVED_TAG_PREFIXES: readonly string[] = [
  "wheel_",
  "theme_",
  "audio_",
  "game_",
  // 2026-12-31 (before the public 2.0): media generation and its companions.
  "media_",
  "video_",
  "generate_",
];

/**
 * TAG names reserved by NAME ONLY (2026-12-31, before the public 2.0): the
 * features are not designed yet, so no value grammar or lifecycle is frozen —
 * only the name. Using one warns "reserved" and does nothing. When one is
 * built it moves into TAG_REGISTRY with its real grammar and leaves this list.
 *
 * `generate`, `video`, `animate`, `audio`: generated video and audio.
 * `game`, `module`, `activity`: JavaScript game modules. The bare stems are
 * listed because the `audio_` / `game_` prefixes above do not match them.
 */
export const RESERVED_TAG_NAMES: readonly string[] = [
  "generate",
  "video",
  "animate",
  "audio",
  "game",
  "module",
  "activity",
];

/**
 * Block comments the preprocessor reads: a comment whose first line is
 * `NAME:` alone. Any other ALL-CAPS header of that shape is framework space —
 * a later version may give it a meaning — so the lint warns
 * (`reserved-block-name`). Today such a block is a plain comment.
 */
export const BLOCK_NAMES: readonly string[] = ["CHARACTERS", "STYLES", "THEMES", "WHEELS"];

/**
 * ALL-CAPS comment headers that stay the author's: ordinary note words the
 * framework will never use as a block name.
 */
export const AUTHOR_BLOCK_NAMES: readonly string[] = ["TODO", "FIXME", "NOTE", "NOTES"];

/**
 * VAR name prefixes owned by the framework. Authors declaring VARs under
 * these prefixes get a lint/preprocessor warning; exact FRAMEWORK_RESULT_VARS
 * names are exempt (redeclaring those is supported — the injector skips them).
 *
 * `_` (2026-10-11, pre-2.0 namespace pass): EVERY leading-underscore VAR
 * belongs to the framework. Registered names (STORY_METADATA_VARS,
 * PLAYER_IDENTITY_VARS, `_agentic_ink_schema`) and registered `_` families
 * (`_direction_<slot>`) are the sanctioned author-declared ones; anything
 * else warns. Listed LAST so the more specific prefixes above win the
 * message. Use reservedVarPrefixFor() rather than scanning this list.
 */
export const RESERVED_VAR_PREFIXES: readonly string[] = [
  "last_",
  "wheel_",
  "qte_",
  "media_playlist_",
  "_story_stat_",
  "_agentic_",
  "_player_",
  "_",
];

/**
 * Story metadata VARs (`VAR _title = "..."` etc.) — the ONE list both
 * metadata parsers read: the TS `InkEngine.getMetadata()` derives from it,
 * and the Rust launcher parser (`extract_metadata` in
 * `src-tauri/src/modules/story.rs`) is pinned to it by
 * `inkNamespace.test.ts` (adding a key on either side without the other
 * fails the build). `kind` is the value grammar: `string` = one quoted
 * string; `list` = one quoted comma list (trimmed, empties dropped); `number`
 * = a bare number; `bool` = bare `true`/`false`. Read once at load; mid-story
 * assignment changes nothing the launcher shows.
 */
export const STORY_METADATA_VARS: ReadonlyArray<{
  name: string;
  kind: "string" | "list" | "number" | "bool";
  doc: string;
}> = [
  { name: "_title", kind: "string", doc: "Story title (launcher)" },
  { name: "_description", kind: "string", doc: "One-paragraph description (launcher)" },
  { name: "_author", kind: "string", doc: "Author credit" },
  { name: "_version", kind: "string", doc: "The story's own release number" },
  { name: "_agentic_ink_schema", kind: "string", doc: "Agentic Ink schema the story targets (the one hard compatibility gate)" },
  { name: "_tags", kind: "list", doc: "Launcher tags" },
  { name: "_estimated_minutes", kind: "number", doc: "Estimated play time in minutes" },
  { name: "_compatible_characters", kind: "list", doc: "Suggested character ids" },
  { name: "_content_warnings", kind: "list", doc: "Content warnings shown before play" },
  { name: "_direction", kind: "string", doc: "Story-wide standing direction for every character" },
  { name: "_secret_cast", kind: "bool", doc: "Hide the whole cast behind the launcher spoiler gate" },
  { name: "_llm_url", kind: "string", doc: "Recommended chat-model download (bare host/path; https:// is re-attached)" },
  { name: "_llm_sha256", kind: "string", doc: "SHA-256 of the recommended model file" },
  { name: "_memory_scope", kind: "string", doc: "Story-wide recall scope (open, horizon, story, story_open, none); # memory_scope: overrides per scene" },
  { name: "_memory_outcome", kind: "string", doc: "Where session outcomes are recorded (both, story_only, character_only, off)" },
  { name: "_game_engine", kind: "string", doc: "Reserved: required game.js engine (game.js is not built; parsed by the launcher only)" },
];

/**
 * Player-identity VARs (Agentic Ink 1.x). A story that wants to cast,
 * collect, or hide the player's identity declares any of these and sets
 * them with plain logic or `# input_var:` capture:
 *
 *   VAR _player_name = ""        // what characters call the player
 *   VAR _player_pronouns = ""    // "she/her" etc.
 *   VAR _player_persona = ""     // one-line description
 *   VAR _player_unknown = ""     // slots that DON'T know the sheet:
 *                                // comma list ("guide, warden") or "all"
 *   VAR _player_known = ""       // re-grant over a denial (same grammar)
 *
 * Resolution at prompt time (identity section, per generation): a non-empty
 * story VAR beats the settings player sheet. **Characters know the sheet by
 * default** — a story that declares nothing greets the player by their
 * sheet name; a player who wants anonymity leaves the sheet empty.
 * `_player_unknown` denies the sheet per character (those characters start
 * nameless and learn names in-world); `_player_known` re-grants over a
 * denial, so `_player_unknown = "all"` + `_player_known = "stalker"` is the
 * "nobody knows you except the one who's been watching" shape. Both are
 * plain VARs — flip them mid-story for unmaskings. Empty string = unset.
 * Underscore-prefixed like all framework-meaningful VARs — invisible to
 * prose broadcast; reaches the LLM only through the identity section.
 * Names are CONTENT to the memory system: they are never written into `.mv2`
 * frames or compacted statements (the player is always "the player" there).
 */
export const PLAYER_IDENTITY_VARS: readonly string[] = [
  "_player_name",
  "_player_pronouns",
  "_player_persona",
  "_player_known",
  "_player_unknown",
];

/**
 * Author-declared VARs that are exempt from the reserved-prefix warning
 * despite living under a reserved prefix. The STORY_METADATA_VARS are the
 * sanctioned `_` metadata declarations (incl. `_agentic_ink_schema`); the
 * `_player_*` identity VARs are the sanctioned names under `_player_`;
 * exact FRAMEWORK_RESULT_VARS names are also exempt (the injector skips
 * them).
 */
export const RESERVED_PREFIX_EXEMPT_VARS: readonly string[] = [
  ...STORY_METADATA_VARS.map((v) => v.name),
  ...PLAYER_IDENTITY_VARS,
];

/**
 * Story-scoped per-character direction VARs (Agentic Ink 1.5). An author
 * declares `VAR _direction_<slot> = ""` and assigns it with plain logic
 * (`~ _direction_guard = "..."`); the standing-direction prompt section reads
 * it for the SPEAKING slot whenever no `# direction_<slot>:` knot tag is
 * present (the tag is the scene-level override). Underscore-prefixed like all
 * framework-meaningful VARs, so it is invisible to prose and — like every
 * story VAR since 1.5 — never broadcast into prompts.
 */
export const DIRECTION_VAR_PREFIX = "_direction_";

/**
 * Registered author-declarable `_` VAR families: `_<name>_<slot>` forms the
 * author declares and the framework reads. Exempt from the `_` reserved-
 * prefix warning (a non-empty suffix is required). `_direction_<slot>` is the
 * precedent for every future per-slot framework VAR (see SLOT_VARS).
 */
export const UNDERSCORE_VAR_FAMILIES: readonly string[] = [DIRECTION_VAR_PREFIX];

/**
 * The reserved VAR prefix an author-declared `VAR name` collides with, or
 * undefined when the name is author space or a sanctioned framework name.
 * Exempt: FRAMEWORK_RESULT_VARS (pass their names in `extraExempt` — they
 * live in the preprocessor), RESERVED_PREFIX_EXEMPT_VARS (metadata + player
 * identity), and the UNDERSCORE_VAR_FAMILIES. The most specific prefix wins
 * (RESERVED_VAR_PREFIXES lists the bare `_` last).
 */
export function reservedVarPrefixFor(
  name: string,
  extraExempt: ReadonlySet<string> = new Set(),
): string | undefined {
  if (extraExempt.has(name) || RESERVED_PREFIX_EXEMPT_VARS.includes(name)) return undefined;
  if (UNDERSCORE_VAR_FAMILIES.some((p) => name.startsWith(p) && name.length > p.length)) {
    return undefined;
  }
  return RESERVED_VAR_PREFIXES.find((p) => name.startsWith(p));
}

/**
 * Names and pronouns in story text (Agentic Ink 1.14) — NOT VARs. The brace
 * form `{<slot>.<key>}` (and `$<slot>.<key>$` in prose tags) prints the cast
 * character's word; `{player.<pronoun key>}` prints the player's. Keys:
 * NAME_KEYS (`first_name`, `last_name`; slots only) and every PRONOUN_KEYS
 * word (any form of any built-in set — `she`, `him`, `her`, `theirs`, `xem`,
 * …), lowercase, Capitalized or UPPERCASE. The preprocessor rewrites each
 * printable form into a call of the internal SLOT_WORD_EXTERNAL, which
 * InkEngine binds; `player` is reserved as a slot name. Single source:
 * `pronounForms.ts`.
 */
export {
  NAME_KEYS,
  PRONOUN_KEYS,
  PRONOUN_SETS,
  PLAYER_OWNER,
  SLOT_WORD_EXTERNAL,
} from "./pronounForms";

/**
 * The FROZEN per-slot VAR set (2026-10-11). For each CHARACTERS-block slot
 * the framework owns exactly these `<slot>` / `<slot>_<suffix>` names:
 *
 * - `injected`: declared by the preprocessor for every slot (an author
 *   redeclaring one is an Ink duplicate-VAR compile error) and written by
 *   StoryPlayer at bind/outfit/request time.
 * - `opt-in`: write-if-declared — StoryPlayer writes the value only when the
 *   story declares the VAR (or uses the `<slot>.standing` dot form, which
 *   the preprocessor expands and declares).
 *
 * RULE: the framework never adds a new `<slot>_<x>` VAR after 2.0 — every
 * other `<slot>_<x>` name is author space. Future per-slot framework VARs use
 * the `_<name>_<slot>` form (precedent: `_direction_<slot>`), which the `_`
 * reserved prefix already protects. `generateSlotVariables` (preprocessor)
 * derives its declarations from the `injected` rows; a test pins every
 * `${slot}_<suffix>` the player code writes to this list.
 */
export const SLOT_VARS: ReadonlyArray<{
  /** "" = the slot identity VAR itself (`VAR vendor = "vendor"`). */
  suffix: string;
  kind: "injected" | "opt-in";
  /** Ink initializer for injected rows; `slot-name` = the quoted slot name. */
  default: string;
}> = [
  { suffix: "", kind: "injected", default: "slot-name" },
  { suffix: "_name", kind: "injected", default: '""' },
  { suffix: "_outfit", kind: "injected", default: '""' },
  { suffix: "_outfit_label", kind: "injected", default: '""' },
  { suffix: "_outfit_folder", kind: "injected", default: '""' },
  { suffix: "_outfit_index", kind: "injected", default: "1" },
  { suffix: "_outfit_count", kind: "injected", default: "1" },
  { suffix: "_outfit_at_start", kind: "injected", default: "true" },
  { suffix: "_outfit_at_end", kind: "injected", default: "true" },
  { suffix: "_outfit_has_transition", kind: "injected", default: "false" },
  { suffix: "_request_outcome", kind: "injected", default: '""' },
  { suffix: "_request_outfit", kind: "injected", default: '""' },
  { suffix: "_request_label", kind: "injected", default: '""' },
  { suffix: "_request_reason", kind: "injected", default: '""' },
  { suffix: "_request_desc", kind: "injected", default: '""' },
  { suffix: "_standing", kind: "opt-in", default: "0" },
  { suffix: "_willing", kind: "opt-in", default: "0" },
  { suffix: "_familiar", kind: "opt-in", default: "0" },
  { suffix: "_memory_count", kind: "opt-in", default: "0" },
];

/** Identifiers reserved for future game.js primitives. */
export const RESERVED_IDENTIFIERS: readonly string[] = [
  "DICE",
  "DECK",
  "CARD",
  "BOARD",
  "GAME",
  "DISPLAY",
  // 2026-12-31, before the public 2.0: game modules.
  "TURN",
  "MODULE",
  "ACTIVITY",
];

/** Line-leading keywords that are reserved and NOT supported — always a hard
 *  preprocessor error (`PERSIST VAR` was dropped 2026-09-23). */
export const RESERVED_KEYWORDS: readonly string[] = ["PERSIST"];

/** Named duration presets accepted wherever the `seconds` grammar applies. */
export const TIMER_DURATION_PRESETS: readonly string[] = [
  "very_short",
  "short",
  "medium",
  "long",
  "very_long",
  "marathon",
];

// ── Derivations (must stay byte-identical to the pre-registry literals) ─────

const registryEntries = Object.entries(TAG_REGISTRY) as ReadonlyArray<[string, TagEntry]>;

/**
 * Tags cleared after each continue() by clearPerBeatTags(). Sticky tags and
 * media_* options (consumed by the media() handler via clearTagsByPrefix)
 * are excluded by construction — see TagClearedBy.
 */
export const PER_BEAT_TAGS: ReadonlySet<string> = new Set(
  registryEntries.filter(([, e]) => e.clearedBy === "beatSet").map(([k]) => k)
);

/**
 * Tag keys whose values are prose and should have $var$ patterns expanded
 * after parsing. Structural tags (max_exchanges, type, timer_*, etc.) are
 * intentionally excluded — their values are tokens, not prose. `room` is
 * structural but its tokens may come from VARs; expandTagValues has a
 * dedicated array branch for it.
 */
export const EXPANDABLE_TAG_KEYS: ReadonlySet<string> = new Set(
  registryEntries.filter(([, e]) => e.expandable).map(([k]) => k)
);

/** media_* companion tags consumed by StoryPlayer's parseMediaOptions. */
export const MEDIA_OPTION_TAGS: ReadonlySet<string> = new Set(
  registryEntries.filter(([, e]) => e.mediaOption !== undefined).map(([k]) => k)
);

type ArrayTagKey = {
  [K in KnownTagKey]: RegistryShape[K] extends { readonly array: true } ? K : never;
}[KnownTagKey];

/** MediaOptions field names derived from the registry (drift breaks pnpm check). */
export type MediaOptionField = {
  [K in KnownTagKey]: RegistryShape[K] extends { readonly mediaOption: infer F extends string }
    ? F
    : never;
}[KnownTagKey];

/**
 * Parsed tag map. Registry keys get their declared shape; the index signature
 * covers dynamic families (beat_<slot>, direction_<slot>,
 * interjection_topics_<slot>) and forward-compat unknown tags.
 */
export type StoryTags = {
  [K in KnownTagKey]?: K extends ArrayTagKey ? string[] : string;
} & {
  [key: string]: string | string[] | undefined;
};

// ── Re-exports from the preprocessor (bindings only — see module rules) ─────

export { FRAMEWORK_EXTERNALS, FRAMEWORK_RESULT_VARS } from "./inkPreprocessor";
