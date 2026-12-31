/**
 * Hand-maintained augmentation for the documentation catalog — the ONLY file
 * where doc metadata is authored by hand. Everything structural (names,
 * grammars, lifecycle, status) derives from the registry in `inkCatalog.ts`.
 *
 * Keyed by catalog id (`tag:<key>`, `fn:<name>`, `var:<name>`, `family:<prefix>`,
 * `block:<name>`, `concept:<name>`, `diag:<rule>`). `inkCatalog.test.ts`
 * enforces: every implemented registry entry has a note with >= 2 keywords;
 * every note key resolves to a live catalog entry; `related` ids resolve;
 * `evidence` paths exist on disk; every lint rule has a `prose` explanation
 * (it becomes the checker's helpId page body).
 *
 * Keywords are natural-language search phrases — write what a story author
 * would actually type, not synonyms of the symbol name.
 */

export interface SnippetRef {
  readonly fixture: string;
  readonly region: string;
}

export interface CatalogNote {
  /** One-line summary — required where the registry has no `doc` (fns/vars/diags). */
  readonly summary?: string;
  readonly keywords?: readonly string[];
  /** Catalog ids of related entries (rendered as links). */
  readonly related?: readonly string[];
  /** Short "don't do this" lines rendered under the entry. */
  readonly pitfalls?: readonly string[];
  /** Snippets injected from recipe fixtures (Phase 2+). */
  readonly examples?: readonly SnippetRef[];
  /** Repo-relative test/fixture paths proving the behavior (gate-checked, not shipped). */
  readonly evidence?: readonly string[];
  /** Extra body paragraph(s); REQUIRED for diagnostics (the helpId page body). */
  readonly prose?: string;
}

export interface StaticDocEntry {
  readonly id: string;
  readonly name: string;
  readonly docPath: string;
  readonly summary: string;
}

export interface RecipeDef {
  readonly id: string;
  /** The task phrased the way a user would ask for it. */
  readonly task: string;
  readonly docPath: string;
  readonly keywords: readonly string[];
  /** Fixture directory under stories/ the snippets extract from. */
  readonly fixture: string;
  /** Catalog ids this recipe teaches. */
  readonly teaches: readonly string[];
}

// Shared evidence path shorthands (checked for existence by the gate).
const EV_FLOW = ["stories/conformance_flow_test", "src/lib/conformance"];
const EV_TAGS = ["stories/conformance_tags_test"];
const EV_MEMORY = ["stories/conformance_memory_test"];
const EV_SALIENT = ["stories/conformance_salient_memory_test"];
const EV_STATS = ["stories/conformance_stats_test"];
const EV_STRING_STAT = ["stories/conformance_string_stat_test"];
const EV_DECIDE = ["stories/conformance_decide_test"];
const EV_MONOLOGUE = ["stories/conformance_monologue_plan_test"];
const EV_MEDIA = ["stories/conformance_media_test", "stories/conformance_media_random_test"];
const EV_SHOT = ["stories/conformance_shot_test"];
const EV_MEDIA_PER_LINE = ["stories/conformance_media_per_line_test"];
const EV_TIMER = ["stories/conformance_timer_test", "stories/conformance_timer_scope_test"];
const EV_TIMER_IDLE = ["stories/conformance_timer_idle_test"];
const EV_METRONOME = ["stories/conformance_metronome_test"];
const EV_HUD = ["stories/conformance_hud_test"];
const EV_OUTFIT = ["stories/conformance_outfit_test", "stories/conformance_outfit_transition_test"];
const EV_THEME = ["stories/conformance_theme_test"];
const EV_WHEEL = ["stories/conformance_wheel_test"];
const EV_IDENTITY = [
  "stories/conformance_player_identity_test",
  "stories/conformance_player_unknown_test",
];
const EV_PRISON = ["stories/prison_systems_test"];
const EV_PAUSE_CONVERSATION = ["stories/conformance_pause_conversation_test", "src/lib/components"];
const EV_MOUNTED = ["src/lib/components"];
const EV_ON_REPLY = ["stories/conformance_on_reply_test", "src/lib/components", "stories/_showcase"];

export const CATALOG_NOTES: Readonly<Record<string, CatalogNote>> = {
  // ── Dialogue & scene tags ─────────────────────────────────────────────────
  "tag:speaker": {
    keywords: ["who is talking", "set the speaking character", "character says the dialogue"],
    related: ["tag:beat", "tag:room", "block:characters"],
    evidence: [...EV_FLOW, ...EV_PRISON],
  },
  "tag:type": {
    keywords: ["conversation or monologue", "dialogue mode", "character talks to themselves", "long speech"],
    related: ["tag:speaker", "tag:max_statements", "tag:mark"],
    pitfalls: [
      "`# type: monologue` is knot-scoped — declare it in every knot that monologues; the next knot is a conversation again.",
      "Choices right after a monologue's tags (no `...`) are breakout buttons, on screen for the whole speech; a pick ends it on the spot. Add `+ []` so the speech can end on its own. Choices after a `...` appear only once the speech is over.",
    ],
    evidence: [...EV_FLOW, ...EV_MONOLOGUE],
  },
  "tag:max_exchanges": {
    keywords: [
      "how many replies before choices", "limit conversation length",
      "speak once then stop", "character says one line",
    ],
    related: ["tag:show_choices", "tag:after_exchanges", "tag:exchanges_aware", "concept:dialogue-scenes"],
    pitfalls: [
      "Use `# max_exchanges: 0` on any beat that should speak once then stop — before choices or diverts.",
      "Unset, a beat is a 3-exchange conversation. A `...` after a conversation beat never cancels it: the player talks, Continue moves on any time, and the pause waits for a tap once the replies run out.",
    ],
    evidence: [...EV_FLOW, ...EV_PAUSE_CONVERSATION],
  },
  "tag:max_statements": {
    keywords: ["monologue length", "statements per beat", "how many lines in a speech"],
    related: ["tag:type", "tag:mark", "tag:words", "diag:monologue-plan-overflow"],
    pitfalls: ["With `# mark:` lines and no `# max_statements:`, each mark gets one statement — set the count to let marks span several."],
    evidence: [...EV_FLOW, ...EV_MONOLOGUE],
  },
  "tag:mark": {
    keywords: [
      "monologue outline", "speech structure", "talking points", "say this exactly",
      "verbatim line", "scripted line in a speech", "build up to a line",
    ],
    related: ["tag:type", "tag:max_statements", "tag:words", "tag:gap", "tag:on_interrupt", "diag:mark-without-monologue", "diag:mark-bracket-syntax", "recipe:planned-monologue"],
    examples: [{ fixture: "recipe_monologue", region: "outline" }],
    pitfalls: [
      "Only a TRAILING `[words: N, statements: N, hold: N]` is an override; a quoted value is printed verbatim as one statement.",
      "Marks need `# type: monologue` in the same knot — on a conversation beat they are ignored.",
    ],
    evidence: EV_MONOLOGUE,
  },
  "tag:words": {
    keywords: ["statement length", "words per statement", "short punchy lines", "keep the speech terse"],
    related: ["tag:mark", "tag:max_statements"],
    evidence: EV_MONOLOGUE,
  },
  "tag:gap": {
    keywords: ["auto advance monologue", "seconds between lines", "dramatic pause", "timed speech", "no tap to continue"],
    related: ["tag:mark", "tag:type", "diag:bad-gap-value", "recipe:planned-monologue"],
    examples: [{ fixture: "recipe_monologue", region: "timed" }],
    pitfalls: ["The gap is a gate: the next statement plays once the wait has passed AND it has been generated. A tap never hurries it. Prefer a preset (`# gap: very_short`) so players set the pace; a plain number only for an exact, story-stated time. Each wait shows as the standard story timer; `# timer_visible: false` hides it."],
    evidence: EV_MONOLOGUE,
  },
  "tag:max_interrupts": {
    keywords: ["let the player interrupt", "interject during a speech", "interrupt budget", "cut in"],
    related: ["tag:on_interrupt", "tag:type", "diag:interrupt-handler-without-budget"],
    pitfalls: ["Default is 0 — no Interject box. Set `# max_interrupts: N` on the knot to allow interjections."],
    evidence: EV_MONOLOGUE,
  },
  "tag:on_interrupt": {
    keywords: [
      "what happens when the player interrupts", "branch on an interjection", "interrogation",
      "respond to an interruption and continue", "classify an outburst",
    ],
    related: ["tag:max_interrupts", "tag:option", "tag:input_var", "tag:on_goal", "tag:decide", "diag:interrupt-decide-without-options", "diag:monologue-divert-unknown-knot", "recipe:planned-monologue"],
    examples: [{ fixture: "recipe_monologue", region: "interjections" }],
    pitfalls: [
      "`decide` classifies against this knot's `# option:` lines; no verdict resumes the speech — a separate `# decide:` knot cannot return to a monologue.",
    ],
    evidence: EV_MONOLOGUE,
  },
  "tag:on_goal": {
    keywords: ["password ends the speech", "goal during a monologue", "stop the monologue when the player says the thing"],
    related: ["tag:goal", "tag:on_interrupt", "tag:max_interrupts", "diag:on-goal-without-goal"],
    evidence: EV_MONOLOGUE,
  },
  "tag:show_choices": {
    keywords: ["when do choices appear", "hide choices during conversation", "choices after talking"],
    related: ["tag:max_exchanges", "tag:goal_choice"],
    evidence: EV_FLOW,
  },
  "tag:input": {
    keywords: ["disable typing", "block player input", "wheel only input", "free text on or off"],
    related: ["tag:input_var", "fn:dialogue_text", "tag:wheel"],
    evidence: EV_FLOW,
  },
  "tag:room": {
    keywords: ["who is present in the scene", "characters in the room", "who witnesses this scene"],
    related: ["tag:speaker", "tag:interjections", "concept:memory-system"],
    pitfalls: ["Everyone in `# room:` WITNESSES the scene — their memory stores record it."],
    evidence: EV_PRISON,
  },
  "tag:addressing": {
    keywords: ["hide the To selector", "lock who the player talks to"],
    related: ["tag:room"],
    evidence: EV_PRISON,
  },
  "tag:interjections": {
    keywords: ["bystanders interrupt", "other characters chime in", "turn off interruptions"],
    related: ["family:interjection_topics_", "tag:room"],
    evidence: EV_PRISON,
  },
  "tag:beat": {
    keywords: [
      "direct what the character says", "scene direction for one line",
      "generated dialogue prompt", "make the character talk about",
    ],
    related: ["tag:speaker", "tag:goal", "family:beat_", "concept:dialogue-scenes"],
    pitfalls: [
      "One beat per segment; prose sharing the segment plays in document order, one tap per piece.",
      "Looping/menu scenes should be static prose with NO beat — each shared segment costs a tap.",
    ],
    evidence: [...EV_FLOW, ...EV_MOUNTED],
  },
  "tag:goal": {
    keywords: ["conversation goal", "detect when the player persuades", "end conversation when achieved"],
    related: ["tag:goal_choice", "tag:on_reply", "tag:beat", "concept:dialogue-scenes"],
    evidence: EV_FLOW,
  },
  "tag:goal_choice": {
    keywords: ["reveal a choice when goal reached", "unlock choice by talking"],
    related: ["tag:goal", "tag:show_choices"],
    evidence: EV_FLOW,
  },
  "tag:after_exchanges": {
    keywords: ["auto advance after talking", "move on after N replies"],
    related: ["tag:max_exchanges", "tag:exchanges_aware"],
    evidence: EV_FLOW,
  },
  "tag:exchanges_aware": {
    keywords: [
      "how many tries left", "last chance", "count the player's replies",
      "character knows the clock is ticking", "one more shot",
    ],
    related: ["tag:max_exchanges", "tag:after_exchanges", "concept:dialogue-scenes"],
    pitfalls: [
      "The character only hears the count — write the beat to say when it matters (\"if they stall, tell them how many tries they have left\"), or it stays silent.",
    ],
    evidence: EV_PAUSE_CONVERSATION,
  },
  "tag:on_reply": {
    keywords: [
      "open conversation with goals", "listen for what the player says", "multiple goals in one conversation",
      "react when the player compliments or insults", "intent triggers a scene",
      "director controls a free conversation", "answer questions about items", "lore on demand",
      "reveal information when the player asks", "keep facts out of the prompt until needed",
    ],
    related: [
      "tag:option", "tag:max_exchanges", "tag:after_exchanges", "tag:goal", "tag:decide",
      "diag:reply-decide-without-options", "diag:reply-goal-unknown-target",
      "diag:reply-decide-without-conversation", "recipe:conversation-goals", "concept:dialogue-scenes",
    ],
    examples: [
      { fixture: "recipe_conversation_goals", region: "goals_conversation" },
      { fixture: "recipe_conversation_goals", region: "goal_stitch" },
    ],
    pitfalls: [
      "A goal's stitch must be in the SAME knot and divert back to the conversation's own stitch to resume it. A target in another knot ends the conversation.",
      "No `...` between the stitch's beat and its divert back — a `...` asks for a tap and clears the text box.",
      "A line that meets no goal already gets the ordinary reply; a catch-all option is optional (an option with no `-> target` is one).",
      "A stitch that returns without a beat (a visit-count guard like `{ praised > 1: -> chat }`) leaves the line to the ordinary reply — that is how a reaction becomes once-only.",
      "To keep what a stitch revealed available for follow-up questions, have it set a VAR that the conversation's `# beat:` includes as `$var$`.",
      "Only lines said to the scripted `# speaker:` are judged — a line addressed to another character in the room is not.",
    ],
    evidence: EV_ON_REPLY,
  },
  "tag:input_var": {
    keywords: [
      "capture typed input", "ask the player a question and store the answer",
      "save what the player types", "ask for a name", "text input into variable",
    ],
    related: ["var:_player_name", "tag:decide", "concept:persistence", "recipe:capture-player-name"],
    pitfalls: ["Captures RAW text, one capture per tag — branch on it or feed it to $var$-expandable tags."],
    evidence: [...EV_MOUNTED, ...EV_STRING_STAT],
  },
  "tag:no_image_context": {
    keywords: ["character describes the image wrongly", "stop talking about the picture"],
    related: ["tag:media"],
    evidence: EV_MEDIA,
  },

  // ── Memory tags ───────────────────────────────────────────────────────────
  "tag:no_memory": {
    keywords: [
      "flashback without memory", "cutscene characters should not remember",
      "tutorial scene not stored", "fake dialogue becomes real memory",
    ],
    related: ["tag:memory_scope", "tag:memory_store", "concept:memory-system", "recipe:flashback-without-memory"],
    pitfalls: [
      "Without this, fake dialogue in flashbacks/tutorials becomes REAL character memory.",
      "It covers every spoken line written in the knot — generated beats, authored lines in quotes, every monologue statement, the player's replies and choices.",
    ],
    evidence: EV_MEMORY,
  },
  "tag:memory_scope": {
    keywords: ["what can characters recall", "limit memory to this story", "cross story memories"],
    related: ["tag:no_memory", "tag:memory_recall", "concept:memory-system"],
    evidence: EV_MEMORY,
  },
  "tag:memory_store": {
    keywords: ["scene not saved to memory", "recall works but nothing stored"],
    related: ["tag:no_memory", "tag:memory_scope"],
    evidence: EV_MEMORY,
  },
  "tag:memory_horizon": {
    keywords: ["new chapter boundary", "playthrough boundary marker"],
    related: ["tag:memory_scope", "concept:memory-system"],
    evidence: EV_MEMORY,
  },
  "tag:memory_event": {
    keywords: [
      "make characters remember this moment", "mark an important event",
      "memorable victory", "store a milestone characters bring up later",
    ],
    related: ["tag:memory_recall", "tag:room", "concept:memory-system", "recipe:memorable-moment"],
    pitfalls: [
      "Write it in third person; it dual-writes to the story store AND every character in # room:.",
      "Place at victories/endings/climaxes, not every scene.",
    ],
    evidence: EV_SALIENT,
  },
  "tag:memory_recall": {
    keywords: [
      "character brings up a past event", "recall a memory in dialogue",
      "remember last session", "greet returning player with a memory",
    ],
    related: ["tag:memory_event", "tag:memory_scope", "concept:memory-system", "recipe:memorable-moment"],
    evidence: EV_SALIENT,
  },

  // ── Stats & scoring ───────────────────────────────────────────────────────
  "tag:stat": {
    keywords: [
      "change a character stat", "raise standing", "relationship points",
      "custom stat like drunkenness", "add points to a character",
    ],
    related: ["tag:llm_scoring", "concept:relationship-stats", "concept:persistence", "recipe:custom-stats"],
    pitfalls: ["Order is `slot, stat_name, delta` — character slot FIRST."],
    evidence: EV_STATS,
  },
  "tag:llm_scoring": {
    keywords: [
      "score the conversation", "judge how the player did", "grade persuasion",
      "points for roleplay",
    ],
    related: ["tag:score_hints", "tag:score_var", "tag:standing_target", "recipe:llm-scored-persuasion"],
    prose:
      "The judge is a NEUTRAL evaluator on the helper slot — never the character. It sees the scene direction, the full attributed transcript, and your # score_hints: verbatim as its scoring rules, and returns structured JSON. Fires once, at whichever conversation exit comes first (an exiting choice, an # after_exchanges: cut, or the chat winding down); on any failure it applies nothing.",
    pitfalls: [
      "Scoring runs ONCE at conversation end, not per exchange.",
      "# score_hints: is REQUIRED — without it, scoring is disabled with a warning.",
    ],
    evidence: [...EV_STATS, ...EV_PRISON],
  },
  "tag:score_hints": {
    keywords: ["guide the scoring judge", "what counts as success"],
    related: ["tag:llm_scoring"],
    pitfalls: ["Required for scoring; be specific with point values — the judge follows your rubric literally."],
    evidence: EV_PRISON,
  },
  "tag:score_var": {
    keywords: ["store the score in a variable", "points into ink variable"],
    related: ["tag:llm_scoring", "tag:score_range"],
    evidence: EV_PRISON,
  },
  "tag:score_range": {
    keywords: ["score bounds", "score from 0 to 10"],
    related: ["tag:score_var"],
    evidence: EV_PRISON,
  },
  "tag:standing_target": {
    keywords: [
      "conversation changes relationship", "judged standing change",
      "let how the player talks affect standing",
    ],
    related: ["tag:llm_scoring", "tag:stat", "concept:relationship-stats"],
    prose:
      "This is the OPT-IN second door into standing (the first is an authored # stat: delta). With it present, the judge returns target_standing — a value SEPARATE from the points score — which is hard-clamped to -5..+5 and then applied through the exact same pipeline as # stat: (Bridge, state file, Transparency Pane). A judged conversation can nudge a relationship, never swing it; big dramatic moves (a betrayal's -20) stay authored. Without this tag, scoring never touches standing.",
    evidence: EV_PRISON,
  },
  "tag:trait_observer": {
    keywords: ["character observes player traits", "personality observation"],
    related: ["tag:llm_scoring", "tag:stat"],
    prose:
      "The third judged outcome, silent by design. With this tag the judge also returns hidden_scores — personality traits it saw in the player (curious, empathetic, dismissive, ...), each -3..+3 — and every non-zero trait is written as a CUSTOM STAT on the named slot through the same pipeline as # stat: <slot>, <trait>, +N: persisted to the character's state file, readable later with stat(slot, \"trait\"), visible in the Transparency Pane, never shown to the player. The tag alone enables the field; the rubric does not need to mention traits (though it may name the ones you care about).",
    pitfalls: ["Trait names are the judge's lowercase words, so read them back defensively — stat(slot, \"curious\") is 0 when the judge never used that word."],
    evidence: EV_PRISON,
  },
  "tag:score_hidden": {
    keywords: ["hide the score change", "secret scoring"],
    related: ["tag:llm_scoring"],
    evidence: EV_PRISON,
  },
  "tag:score_label": {
    keywords: ["name the score toast", "label the points popup"],
    related: ["tag:llm_scoring"],
    evidence: EV_PRISON,
  },

  // ── Decide (free-text routing) ────────────────────────────────────────────
  "tag:decide": {
    keywords: [
      "branch on what the player typed", "classify free text",
      "route typed input to knots", "understand player intent",
    ],
    related: ["tag:input_var", "diag:decide-without-options", "recipe:route-typed-input"],
    pitfalls: [
      "Open conversation should be an explicit `chat` option; the trailing divert is failure safety only.",
    ],
    evidence: EV_DECIDE,
  },
  "tag:decide_var": {
    keywords: ["store which option won", "decision result variable"],
    related: ["tag:decide", "diag:decide-var-same-knot"],
    evidence: EV_DECIDE,
  },
  "tag:option": {
    keywords: ["decide option branch", "classification case", "conversation goal"],
    related: ["tag:decide", "tag:on_reply"],
    evidence: EV_DECIDE,
  },

  // ── Media ─────────────────────────────────────────────────────────────────
  "tag:media": {
    keywords: [
      "show an image", "change the picture", "display a photo matching the scene",
      "semantic image search", "play a video",
    ],
    related: ["tag:shot", "fn:media", "fn:media_video", "tag:media_transition", "concept:media-selection", "recipe:right-image-for-the-moment"],
    pitfalls: [
      "A description value runs the SLOW semantic search — do it once per scene, then cycle the results for free (see the media-selection concept).",
      "A description search only finds photos. To play a video from a description, use ~ media_video(\"...\") (or add # media_type: video); a named .mp4/.webm/.mov file plays directly.",
    ],
    evidence: EV_MEDIA,
  },
  "tag:shot": {
    keywords: [
      "pick image matching the dialogue", "expression matches the mood",
      "auto select character image",
    ],
    related: ["tag:media", "tag:outfit", "tag:media_per_line"],
    evidence: EV_SHOT,
  },
  "tag:media_per_line": {
    keywords: [
      "image changes every line", "reaction picks the picture",
      "expression drives the image", "portrait follows the mood", "talking head",
    ],
    related: ["tag:shot", "tag:media", "tag:media_count", "recipe:right-image-for-the-moment"],
    pitfalls: [
      "Captions do the matching. An image with no .txt caption is matched by its filename alone — caption (or name) the files by expression and body language: angry, looks away, arms crossed.",
      "Pair it with a # media: description to pin the framing (\"waist-up, looking at the camera\"); alone, it picks from the speaker's whole outfit layer or character folder.",
    ],
    evidence: EV_MEDIA_PER_LINE,
  },
  "tag:media_count": {
    keywords: ["more than 7 images", "bigger image pool", "keep N search results", "how many images a search keeps"],
    related: ["tag:media", "tag:media_next", "tag:media_per_line"],
    pitfalls: [
      "Setting it switches the search to pool mode — no ranker LLM call, so the first image is CLIP's top hit, not an LLM's judgment. # media_not: still filters.",
    ],
    evidence: EV_MEDIA_PER_LINE,
  },
  "tag:media_next": {
    keywords: ["next image in folder", "cycle images forward"],
    related: ["fn:media_next", "tag:media", "concept:media-selection"],
    evidence: EV_MEDIA,
  },
  "tag:media_prev": {
    keywords: ["previous image", "cycle images backward"],
    related: ["fn:media_prev"],
    evidence: EV_MEDIA,
  },
  "tag:media_random": {
    keywords: ["random image from folder", "shuffle pictures"],
    related: ["fn:media_random", "concept:media-selection"],
    evidence: EV_MEDIA,
  },
  "tag:media_transition": {
    keywords: ["fade between images", "crossfade transition"],
    related: ["tag:media"],
    evidence: EV_MEDIA,
  },
  "tag:media_effect": {
    keywords: ["image effect", "visual filter on media", "black and white", "blur the picture", "flashback look", "combine effects"],
    related: ["tag:media"],
    evidence: EV_MEDIA,
  },
  "tag:media_loop": {
    keywords: ["loop the video", "repeat video segment"],
    related: ["tag:media", "tag:media_start", "fn:media_video"],
    evidence: EV_MEDIA,
  },
  "tag:media_start": {
    keywords: ["video start time", "play video from timestamp"],
    related: ["tag:media_end", "tag:media_loop"],
    evidence: EV_MEDIA,
  },
  "tag:media_end": {
    keywords: ["video end time", "stop video at timestamp"],
    related: ["tag:media_start"],
    evidence: EV_MEDIA,
  },
  "tag:media_persistent": {
    keywords: ["keep image across scenes", "image stays on knot change"],
    related: ["tag:media", "fn:clear_media"],
    evidence: EV_MEDIA,
  },
  "tag:media_threshold": {
    keywords: ["image match confidence", "minimum similarity for image"],
    related: ["tag:media"],
    evidence: EV_MEDIA,
  },
  "tag:media_not": {
    keywords: ["exclude images", "avoid matching certain pictures"],
    related: ["tag:media"],
    evidence: EV_MEDIA,
  },
  "tag:media_from": {
    keywords: ["search a specific folder", "image from character folder", "story subfolder media"],
    related: ["tag:media", "diag:bad-path"],
    evidence: EV_MEDIA,
  },
  "tag:media_type": {
    keywords: ["images only or videos only", "restrict media kind"],
    related: ["tag:media", "fn:media_video"],
    evidence: EV_MEDIA,
  },
  "tag:media_fit": {
    keywords: ["image scaling", "cover or contain fit"],
    related: ["tag:media"],
    evidence: EV_MEDIA,
  },

  // ── Timers, rhythm, QTE, SFX ─────────────────────────────────────────────
  "tag:timer": {
    keywords: [
      "countdown timer", "time limit on a choice", "auto advance after seconds",
      "timed challenge",
    ],
    related: ["tag:timer_fail", "tag:timer_idle", "fn:timer_cancel", "recipe:timed-challenge"],
    pitfalls: ["Prefer a length preset (`short`, `long`, …) over a number: each player sets a range per preset in Settings → You → Timers and every timer draws a time inside it. Write plain seconds only when the story itself states the time (\"self-destructs in five seconds\")."],
    evidence: EV_TIMER,
  },
  "tag:timer_idle": {
    keywords: ["player idle too long", "silence timer", "prompt after no input"],
    related: ["tag:timer", "diag:bad-timer-idle-value"],
    evidence: EV_TIMER_IDLE,
  },
  "tag:timer_scope": {
    keywords: ["timer survives knot change", "stop timer on scene exit"],
    related: ["tag:timer"],
    evidence: EV_TIMER,
  },
  "tag:timer_duration": {
    keywords: ["timer length", "how long the countdown runs"],
    related: ["tag:timer"],
    evidence: EV_TIMER,
  },
  "tag:timer_fail": {
    keywords: ["what happens when time runs out", "timeout divert"],
    related: ["tag:timer"],
    evidence: EV_TIMER,
  },
  "tag:timer_stop": {
    keywords: ["cancel the countdown via tag", "stop the timer with a tag"],
    related: ["tag:timer", "fn:timer_stop"],
    evidence: EV_TIMER,
  },
  "tag:timer_style": {
    keywords: ["timer appearance", "bar or ring countdown"],
    related: ["tag:timer"],
    evidence: EV_TIMER,
  },
  "tag:timer_visible": {
    keywords: ["hidden timer", "invisible countdown"],
    related: ["tag:timer"],
    evidence: EV_TIMER,
  },
  "tag:timer_warning": {
    keywords: ["timer warning sound", "alert when almost out of time"],
    related: ["tag:timer", "tag:sfx"],
    evidence: EV_TIMER,
  },
  "tag:timer_urgency": {
    keywords: ["timer urgency effects", "countdown panic escalation"],
    related: ["tag:timer"],
    evidence: EV_TIMER,
  },
  "tag:timer_position": {
    keywords: ["where the timer shows on screen", "move the countdown display"],
    related: ["tag:timer"],
    evidence: EV_TIMER,
  },
  "tag:metronome_bpm": {
    keywords: ["rhythm beat", "metronome tempo", "music timing game"],
    related: ["fn:metronome_set_bpm", "tag:metronome_stop"],
    evidence: EV_METRONOME,
  },
  "tag:metronome_sound": {
    keywords: ["metronome click sound", "change the beat sound"],
    related: ["tag:metronome_bpm"],
    evidence: EV_METRONOME,
  },
  "tag:metronome_beats": {
    keywords: ["beats per measure", "accent beat"],
    related: ["tag:metronome_bpm"],
    evidence: EV_METRONOME,
  },
  "tag:metronome_duration": {
    keywords: ["metronome run length", "how long the beat plays"],
    related: ["tag:metronome_bpm"],
    evidence: EV_METRONOME,
  },
  "tag:metronome_stop": {
    keywords: ["stop the metronome", "end the rhythm section"],
    related: ["tag:metronome_bpm", "fn:metronome_stop"],
    evidence: EV_METRONOME,
  },
  "tag:qte_attempts": {
    keywords: ["quick time event retries", "how many tries"],
    related: ["fn:qte_prompt", "recipe:quick-time-events"],
    evidence: EV_TAGS,
  },
  "tag:qte_time_penalty": {
    keywords: ["failed qte costs time", "lose seconds on failure"],
    related: ["fn:qte_prompt"],
    evidence: EV_TAGS,
  },
  "tag:qte_fail_effect": {
    keywords: ["screen effect on qte fail", "shake on missed press"],
    related: ["fn:qte_prompt", "fn:screen_shake"],
    evidence: EV_TAGS,
  },
  "tag:sfx": {
    keywords: ["play a sound effect", "sound on this line"],
    related: ["tag:timer_warning"],
    evidence: EV_TAGS,
  },

  // ── HUD ───────────────────────────────────────────────────────────────────
  "tag:hud_action": {
    keywords: [
      "persistent side button", "inventory button", "action the player can always press",
    ],
    related: ["fn:hud_route", "tag:hud_uses", "concept:hud-buttons"],
    pitfalls: [
      "Direct form `# hud_action: id, Label, -> knot` jumps the real story — no sandboxed action knot needed.",
      "End an action knot with `-> DONE`; a plain `-> knot` there moves nobody. To leave: `~ hud_route(\"knot\")`, then `-> DONE`.",
      "Buttons survive knot changes: `# hud_clear: true` on every exit.",
    ],
    evidence: EV_HUD,
  },
  "tag:hud_disable": {
    keywords: ["grey out a hud button", "disable a side button", "disable several buttons at once"],
    related: ["tag:hud_action", "tag:hud_enable", "tag:hud_cooldown"],
    pitfalls: [
      "Name several buttons with a comma list — `# hud_disable: fire, scan` — or repeat the tag; both work.",
      "A sandboxed action knot can't disable its own button (its tags are not read). `~ hud_route(\"knot\")` out to a normal knot that carries the tag, or use `# hud_cooldown:` for a timed lock.",
    ],
    evidence: [...EV_HUD, "stories/conformance_hud_cooldown_test"],
  },
  "tag:hud_enable": {
    keywords: ["re-enable a hud button", "turn a side button back on", "enable several buttons at once"],
    related: ["tag:hud_action", "tag:hud_disable"],
    pitfalls: ["Enabling a button does not skip a running `# hud_cooldown:` — it stays locked until the clock runs out."],
    evidence: [...EV_HUD, "stories/conformance_hud_cooldown_test"],
  },
  "tag:hud_cooldown": {
    keywords: [
      "cooldown on a button", "stop the player spamming a button", "rate limit a hud button",
      "lock a button for a few seconds", "button recharge", "can't press again for N seconds",
    ],
    related: ["tag:hud_action", "tag:hud_uses", "tag:hud_disable"],
    pitfalls: [
      "The message is the LAST field and may contain commas, but never `{`, `}` or `|` — write the seconds-left as `[time]`: `# hud_cooldown: flip, 5, Coin is back in [time]s`.",
      "The lock starts when a press succeeds — a refused press (button already locked) never restarts it.",
      "It is NOT reset by knot changes (unlike `# hud_uses:`), is frozen while a menu/dialog is open, and is kept in saves.",
      "Declare it after the `# hud_action:` it belongs to (same beat is fine). Seconds must be a positive number.",
    ],
    evidence: ["stories/conformance_hud_cooldown_test"],
  },
  "tag:hud_clear": {
    keywords: ["remove all hud buttons", "clear the side buttons"],
    related: ["tag:hud_action"],
    evidence: EV_HUD,
  },
  "tag:hud_uses": {
    keywords: ["limited use button", "button with charges"],
    related: ["tag:hud_action"],
    evidence: EV_HUD,
  },
  "tag:hud_output": {
    keywords: ["hud action result routing", "where hud results go"],
    related: ["tag:hud_action"],
    evidence: EV_HUD,
  },

  // ── Outfits ───────────────────────────────────────────────────────────────
  "tag:outfit": {
    keywords: [
      "change character clothes", "wear an outfit", "character appearance state",
    ],
    related: ["tag:outfit_series", "tag:outfit_request", "tag:outfit_menu", "concept:character-outfits", "concept:media-selection", "recipe:outfits-and-transitions"],
    pitfalls: ["Characters start UN-worn (root-image scope). Reserved values: `default` (declared default), `none` (un-wear)."],
    evidence: EV_OUTFIT,
  },
  "tag:outfit_for": {
    keywords: ["outfit for a specific character slot", "dress a particular character"],
    related: ["tag:outfit"],
    evidence: EV_OUTFIT,
  },
  "tag:outfit_not": {
    keywords: ["exclude outfit from search", "never match this outfit"],
    related: ["tag:outfit"],
    evidence: EV_OUTFIT,
  },
  "tag:outfit_request": {
    keywords: [
      "player asks character to change clothes", "resolve a clothing request",
      "request an activity outfit",
    ],
    related: ["tag:on_unresolved", "tag:outfit", "tag:outfit_menu", "diag:outfit-request-without-unresolved"],
    evidence: [...EV_OUTFIT, "stories/_coach_workout"],
  },
  "tag:outfit_menu": {
    keywords: [
      "let the player pick an outfit from a list", "outfit dropdown menu",
      "selection list of outfits with thumbnails",
    ],
    related: ["tag:outfit_menu_for", "tag:outfit", "tag:outfit_request", "tag:outfit_series", "diag:outfit-menu-var-same-knot", "diag:outfit-hardcoded"],
    pitfalls: [
      "One row per OUTFIT — a series outfit is ONE row, never one per stage. The player picks the outfit; committing it starts the series at stage 1, and the story advances stages with `# outfit_series: +1` or transition knots.",
      "Never copy outfit ids, labels, or stage names from a character file into the story, and never map the pick to a stage number — the player's character has different outfits. Use `$<slot>_request_outfit$` / `$<slot>_request_label$` as-is.",
    ],
    evidence: ["stories/conformance_outfit_menu_test", "stories/_showcase"],
  },
  "tag:outfit_menu_for": {
    keywords: ["outfit menu target slot", "which character the menu lists"],
    related: ["tag:outfit_menu"],
    evidence: ["stories/conformance_outfit_menu_test"],
  },
  "tag:outfit_request_for": {
    keywords: ["outfit request target slot", "which character the request is for"],
    related: ["tag:outfit_request"],
    evidence: EV_OUTFIT,
  },
  "tag:on_unresolved": {
    keywords: ["clarify an ambiguous request", "fallback when request fails"],
    related: ["tag:outfit_request"],
    evidence: EV_OUTFIT,
  },
  "tag:outfit_series": {
    keywords: ["outfit with numbered stages", "progressive outfit states"],
    related: ["tag:outfit", "tag:outfit_transition", "concept:character-outfits", "diag:outfit-hardcoded"],
    pitfalls: [
      "Stages are character data — how many there are and what each looks like differ per character. Step relatively (`+1` when the story moves on); use absolute `1` to restart, never a number looked up from one character's file.",
      "`# outfit:` with a new outfit already starts at stage 1 — don't follow a menu pick with an absolute stage.",
      "Branch on `<slot>_outfit_index`, `<slot>_outfit_count`, `<slot>_outfit_at_end` — never on stage labels.",
    ],
    evidence: EV_OUTFIT,
  },
  "tag:outfit_transition": {
    keywords: ["outfit change animation knot", "transition between outfit stages"],
    related: ["tag:outfit_series", "diag:transition-knot-exit"],
    evidence: EV_OUTFIT,
  },

  // ── Checkpoints & death (1.7) ────────────────────────────────────────────
  "tag:checkpoint": {
    keywords: [
      "chapter checkpoint save", "save point the player can return to",
      "chapter select", "resume from a chapter", "checkpoint before a boss",
    ],
    related: ["tag:death", "diag:checkpoint-empty-label", "diag:checkpoint-duplicate-label", "diag:checkpoint-in-death-knot"],
    pitfalls: [
      "The label's slug IS the slot identity — the same label always overwrites the same slot, whichever character's run reaches it. Keep labels unique per story.",
      "Labels are NOT $var$-expanded (a per-cast label would fork the checkpoint).",
    ],
    evidence: ["stories/conformance_checkpoint_test"],
  },
  "tag:death": {
    keywords: [
      "game over screen", "player death", "failure state", "kill the player",
      "restart after dying", "continue from last checkpoint",
    ],
    related: ["tag:death_hint", "tag:checkpoint", "diag:death-missing-end"],
    pitfalls: [
      "The death knot must end with `-> END` — the screen shows at the END settle, after the knot's prose plays.",
      "times_died increments immediately and permanently (story-wide + per-character run), even if the player quits at the screen.",
    ],
    evidence: ["stories/conformance_death_test"],
  },
  "tag:death_hint": {
    keywords: ["retry hint on the death screen", "tip after dying"],
    related: ["tag:death", "diag:death-hint-orphan"],
    evidence: ["stories/conformance_death_test"],
  },

  // ── Presentation ──────────────────────────────────────────────────────────
  "tag:theme": {
    keywords: ["change ui colors", "story visual theme", "dark mood styling"],
    related: ["block:themes", "diag:undeclared-theme"],
    evidence: EV_THEME,
  },
  "tag:wheel": {
    keywords: [
      "word wheel", "radial choice menu", "dialogue wheel preset",
      "controller friendly choices",
    ],
    related: ["block:wheels", "tag:input", "diag:undeclared-wheel"],
    evidence: EV_WHEEL,
  },
  "tag:wheel_slot": {
    keywords: ["pin a choice to a wheel position", "put this choice on the right side"],
    related: ["tag:wheel", "diag:wheel-slot-misplaced"],
    evidence: EV_WHEEL,
  },
  "tag:wheel_x": { keywords: ["wheel axis label horizontal", "name the wheel x axis"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_y": { keywords: ["wheel axis label vertical", "name the wheel y axis"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_up": { keywords: ["wheel position up", "top wheel option"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_up_right": { keywords: ["wheel position up right", "upper right wheel option"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_right": { keywords: ["wheel position right", "right wheel option"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_down_right": { keywords: ["wheel position down right", "lower right wheel option"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_down": { keywords: ["wheel position down", "bottom wheel option"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_down_left": { keywords: ["wheel position down left", "lower left wheel option"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_left": { keywords: ["wheel position left", "left wheel option"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_up_left": { keywords: ["wheel position up left", "upper left wheel option"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_mood": { keywords: ["wheel mood coloring", "tone tint on wheel options"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_mode": { keywords: ["wheel fill mode", "how wheel options are generated"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_options": { keywords: ["wheel option count", "how many wheel entries"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_static": { keywords: ["wheel without llm fill", "verbatim wheel entries"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_show_axes": { keywords: ["show wheel axis labels", "display wheel axes"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_color_code": { keywords: ["wheel color coding", "color the wheel choices"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_enabled": { keywords: ["turn the wheel off", "disable the word wheel"], related: ["tag:wheel"], evidence: EV_WHEEL },
  "tag:wheel_topics": {
    keywords: ["suggest wheel topics", "wheel conversation subjects"],
    related: ["tag:wheel"],
    evidence: EV_WHEEL,
  },

  // ── Dynamic tag families ─────────────────────────────────────────────────
  "family:beat_": {
    keywords: ["direct one character in a group scene", "per character beat"],
    related: ["tag:beat", "tag:room"],
    evidence: EV_PRISON,
  },
  "family:direction_": {
    keywords: [
      "standing direction for one character", "secret role brief",
      "only one character knows",
    ],
    related: ["family:beat_", "concept:dialogue-scenes"],
    pitfalls: ["Only the speaking slot sees its direction — use it for secrets other characters must not know."],
    evidence: EV_PRISON,
  },
  "family:interjection_topics_": {
    keywords: ["what a bystander interrupts about", "per character interruption topics"],
    related: ["tag:interjections"],
    evidence: EV_PRISON,
  },

  // ── Functions (framework externals) ───────────────────────────────────────
  "fn:media": {
    summary: "Function form of # media: — resolve and show media from logic, honoring all # media_* options.",
    keywords: ["show image from logic", "media function call"],
    related: ["tag:media", "fn:media_video", "fn:clear_media"],
    evidence: EV_MEDIA,
  },
  "fn:media_video": {
    summary: "Video-only form of media(): resolve and play a video from logic, honoring the # media_* options (# media_loop: N plays it N times). Never shows a photo — a miss shows the placeholder.",
    keywords: ["play a video", "show a video clip", "loop a video n times", "only search videos"],
    related: ["fn:media", "tag:media_type", "tag:media_loop"],
    pitfalls: [
      "Videos are found by their .txt sidecar and filename words (the VLM does not describe videos) — write a sidecar for every clip you want a description search to reach.",
      "Animated GIF/WebP are images: use media() for them; # media_loop: does not control their looping.",
    ],
    evidence: ["stories/conformance_media_video_test", "stories/_showcase"],
  },
  "fn:clear_media": {
    summary: "Clear the displayed media without changing the persistence mode.",
    keywords: ["remove the image", "blank the screen media"],
    related: ["tag:media_persistent"],
    evidence: EV_MEDIA,
  },
  "fn:hud_route": {
    summary: "Route a sandboxed HUD action knot's outcome back into the story at a named knot.",
    keywords: ["hud action jump", "route hud to knot", "leave a loop from a button"],
    related: ["tag:hud_action", "concept:hud-buttons"],
    pitfalls: [
      "Follow it with `-> DONE`: the move happens after the action finishes. Never `->->` (a press is not a tunnel call) or a plain `-> knot`.",
      "Pass the bare knot name — `hud_route(\"track_exit\")`, not `\"-> track_exit\"`. If an action calls it twice, the first call wins.",
    ],
    evidence: EV_HUD,
  },
  "fn:timer_cancel": {
    summary: "Cancel the active timer silently (no fail divert fires).",
    keywords: ["cancel countdown", "player made it in time"],
    related: ["tag:timer", "fn:timer_stop"],
    evidence: EV_TIMER,
  },
  "fn:timer_pause": {
    summary: "Pause the active timer's countdown.",
    keywords: ["pause the timer", "freeze the countdown"],
    related: ["fn:timer_resume"],
    evidence: EV_TIMER,
  },
  "fn:timer_resume": {
    summary: "Resume a paused timer.",
    keywords: ["resume the timer", "unpause the countdown"],
    related: ["fn:timer_pause"],
    evidence: EV_TIMER,
  },
  "fn:timer_stop": {
    summary: "Stop the active timer (function form of # timer_stop:).",
    keywords: ["stop the countdown", "kill the timer from logic"],
    related: ["tag:timer"],
    evidence: EV_TIMER,
  },
  "fn:metronome_set_bpm": {
    summary: "Change the running metronome's tempo from logic.",
    keywords: ["change tempo", "speed up the beat"],
    related: ["tag:metronome_bpm"],
    evidence: EV_METRONOME,
  },
  "fn:metronome_stop": {
    summary: "Stop the metronome (function form of # metronome_stop:).",
    keywords: ["stop the beat", "end the metronome from logic"],
    related: ["tag:metronome_bpm"],
    evidence: EV_METRONOME,
  },
  "fn:pacing_pause": {
    summary: "Hold the story for a number of seconds (decimals allowed) before the next line.",
    keywords: ["dramatic pause", "wait before next line"],
    related: ["fn:pacing_speed"],
    evidence: EV_TAGS,
  },
  "fn:pacing_speed": {
    summary: "Set the text reveal speed multiplier.",
    keywords: ["text speed", "slow typewriter effect"],
    related: ["fn:pacing_pause"],
    evidence: EV_TAGS,
  },
  "fn:qte_prompt": {
    summary: "Single-button quick-time event: press the shown action within the duration or divert to fail.",
    keywords: ["quick time event", "press button in time", "reaction test"],
    related: ["fn:qte_sequence", "fn:qte_mash", "tag:qte_attempts", "recipe:quick-time-events"],
    evidence: EV_TAGS,
  },
  "fn:qte_sequence": {
    summary: "Multi-button sequence QTE: enter the button string in order within the duration.",
    keywords: ["button combo", "sequence challenge"],
    related: ["fn:qte_prompt"],
    evidence: EV_TAGS,
  },
  "fn:qte_mash": {
    summary: "Mash QTE: press one button a target number of times within the duration.",
    keywords: ["button mashing", "rapid press challenge"],
    related: ["fn:qte_prompt"],
    evidence: EV_TAGS,
  },
  "fn:qte_choice": {
    summary: "Timed choice QTE: pick one of the options before the duration expires.",
    keywords: ["timed choice", "pick fast"],
    related: ["fn:qte_prompt", "tag:timer"],
    evidence: EV_TAGS,
  },
  "fn:dialogue_text": {
    summary: "Ask the player for one line of free text mid-flow; returns what they typed.",
    keywords: ["prompt for text", "ask a question inline", "get typed answer"],
    related: ["tag:input_var", "tag:input"],
    evidence: [...EV_TAGS, ...EV_MOUNTED],
  },
  "fn:media_next": {
    summary: "Advance the media playlist to the next file (function form of # media_next:).",
    keywords: ["next picture from logic", "advance the slideshow"],
    related: ["tag:media_next"],
    evidence: EV_MEDIA,
  },
  "fn:media_prev": {
    summary: "Step the media playlist back one file.",
    keywords: ["previous picture from logic", "step the slideshow back"],
    related: ["tag:media_prev"],
    evidence: EV_MEDIA,
  },
  "fn:media_random": {
    summary: "Jump to a random playlist file (avoids an immediate repeat).",
    keywords: ["random picture from logic", "shuffle the slideshow"],
    related: ["tag:media_random"],
    evidence: EV_MEDIA,
  },
  "fn:screen_shake": {
    summary: "Shake the screen (impact/explosion feedback).",
    keywords: ["screen shake effect", "impact feedback"],
    related: ["fn:screen_flash"],
    evidence: ["stories/conformance_screen_effects_test"],
  },
  "fn:screen_flash": {
    summary: "Flash the screen a color (damage/lightning feedback).",
    keywords: ["screen flash effect", "damage flash"],
    related: ["fn:screen_shake"],
    evidence: ["stories/conformance_screen_effects_test"],
  },

  // ── Player identity VARs ──────────────────────────────────────────────────
  "var:_player_name": {
    summary: "Story-cast player name — overrides the settings sheet for this story.",
    keywords: [
      "set the player's name", "cast the player as a character", "use captured name",
    ],
    related: ["tag:input_var", "var:_player_known", "concept:player-identity", "recipe:capture-player-name"],
    evidence: EV_IDENTITY,
  },
  "var:_player_pronouns": {
    summary: "Story-cast player pronouns — overrides the settings sheet for this story, for characters and for {player.she}-style keys in story text.",
    keywords: ["set player pronouns", "how characters refer to the player", "player pronouns in narration"],
    related: ["var:_player_name", "concept:player-identity", "concept:names-and-pronouns"],
    evidence: EV_IDENTITY,
  },
  "var:_player_persona": {
    summary: "Story-cast player persona/backstory — overrides the settings sheet for this story.",
    keywords: ["player backstory", "who the player is in this story"],
    related: ["var:_player_name", "concept:player-identity"],
    evidence: EV_IDENTITY,
  },
  "var:_player_known": {
    summary: "Comma slot-list (or `all`) re-granting sheet knowledge over a denial.",
    keywords: ["character knows the player's name", "re-grant identity"],
    related: ["var:_player_unknown", "concept:player-identity"],
    evidence: EV_IDENTITY,
  },
  "var:_player_unknown": {
    summary: "Comma slot-list (or `all`) denying the settings sheet — those characters start nameless and learn names in-world.",
    keywords: [
      "characters don't know who the player is", "stranger meeting",
      "hide the player's identity",
    ],
    related: ["var:_player_known", "concept:player-identity", "recipe:hide-player-identity"],
    evidence: EV_IDENTITY,
  },

  // ── Result vars (grouped page) ────────────────────────────────────────────
  "var:last_media_path": { summary: "Folder-relative path of the last shown media.", keywords: ["which image is showing", "current media path"], related: ["tag:media"], evidence: EV_MEDIA },
  "var:last_media_filename": { summary: "Filename of the last shown media.", keywords: ["current image filename", "name of shown picture"], related: ["tag:media"], evidence: EV_MEDIA },
  "var:last_media_description": { summary: "Sidecar description of the last shown media.", keywords: ["current image description", "what the picture shows"], related: ["tag:media"], evidence: EV_MEDIA },
  "var:last_media_confidence": { summary: "Match confidence of the last media resolution.", keywords: ["image match confidence", "how good was the match"], related: ["tag:media_threshold"], evidence: EV_MEDIA },
  "var:last_media_was_generated": { summary: "Whether the last media came from generation (always false today).", keywords: ["was image generated", "generated media flag"], related: ["tag:media"], evidence: EV_MEDIA },
  "var:last_media_candidates": { summary: "Candidate list of the last media search.", keywords: ["image search candidates", "what else matched"], related: ["tag:media"], evidence: EV_MEDIA },
  "var:last_media_reasoning": { summary: "Picker reasoning for the last media choice.", keywords: ["why this image", "media pick reasoning"], related: ["tag:media"], evidence: EV_MEDIA },
  "var:last_media_source": { summary: "Resolution source of the last media (search/exact/none).", keywords: ["how image was picked", "media resolution source"], related: ["tag:media"], evidence: EV_MEDIA },
  "var:last_media_score_source": { summary: "Scoring backend of the last media pick.", keywords: ["image scoring backend", "clip or llm pick"], related: ["tag:media"], evidence: EV_MEDIA },
  "var:media_playlist_index": { summary: "1-based position in the active media playlist.", keywords: ["playlist position", "which slide number"], related: ["tag:media_next"], evidence: EV_MEDIA },
  "var:media_playlist_count": { summary: "File count of the active media playlist.", keywords: ["playlist size", "how many slides"], related: ["tag:media_next"], evidence: EV_MEDIA },
  "var:qte_success": { summary: "Whether the last QTE succeeded.", keywords: ["did the qte succeed", "qte pass or fail"], related: ["fn:qte_prompt"], evidence: EV_TAGS },
  "var:qte_result": { summary: "Outcome detail string of the last QTE.", keywords: ["qte outcome detail", "qte result string"], related: ["fn:qte_prompt"], evidence: EV_TAGS },
  "var:qte_attempts_used": { summary: "Attempts consumed by the last QTE.", keywords: ["qte attempts used", "tries it took"], related: ["tag:qte_attempts"], evidence: EV_TAGS },
  "var:qte_presses": { summary: "Press count reached in the last mash QTE.", keywords: ["mash press count", "how many presses"], related: ["fn:qte_mash"], evidence: EV_TAGS },
  "var:last_score_change": { summary: "Points applied by the most recent scoring pass.", keywords: ["points just gained", "last score delta"], related: ["tag:llm_scoring"], evidence: EV_STATS },
  "var:total_score": { summary: "Running score total across scoring passes.", keywords: ["current total points", "running score"], related: ["tag:llm_scoring"], evidence: EV_STATS },

  // ── Blocks ────────────────────────────────────────────────────────────────
  "block:characters": {
    keywords: [
      "declare characters", "character slots", "cast of the story",
      "recommended cast", "player picks the character", "secret character",
      "slot needs an outfit", "requires staged outfit",
    ],
    related: [
      "tag:speaker", "tag:room", "concept:dialogue-scenes", "concept:slots-vs-characters",
      "diag:bad-character-slot", "diag:slot-requirement-undeclared",
    ],
    pitfalls: [
      "Characters come from the /* CHARACTERS: */ block, never `CHARACTER x = ...` lines.",
      "`requires:` / `cast:` / `secret:` only steer the launcher — play still degrades gracefully for a character that lacks an outfit.",
    ],
    evidence: [...EV_FLOW, ...EV_PRISON, "stories/conformance_cast_intent_test"],
  },
  "block:styles": {
    keywords: ["custom text style", "colored text", "bold shouting style"],
    related: ["concept:dialogue-scenes"],
    evidence: ["stories/conformance_styles_test"],
  },
  "block:themes": {
    keywords: ["declare ui themes", "story color scheme"],
    related: ["tag:theme"],
    evidence: EV_THEME,
  },
  "block:wheels": {
    keywords: ["declare wheel presets", "custom dialogue wheel layout"],
    related: ["tag:wheel"],
    evidence: EV_WHEEL,
  },

  // ── Concepts ──────────────────────────────────────────────────────────────
  "concept:slots-vs-characters": {
    keywords: [
      "difference between slot and character", "cast a character into a role",
      "swap characters between stories", "who plays the role",
    ],
    related: ["block:characters", "concept:character-files", "concept:persistence"],
    evidence: [...EV_FLOW, "characters/aria_vale_base/aria_vale_base.toml"],
  },
  "concept:character-files": {
    keywords: [
      "create a character", "make a new character file", "character toml format",
      "character personality and voice", "add my own character",
    ],
    related: ["concept:slots-vs-characters", "concept:character-outfits", "tag:stat"],
    pitfalls: [
      "Every simple field must appear BEFORE the first [table] header, or TOML assigns it to that table.",
    ],
    evidence: ["characters/aria_vale_base/aria_vale_base.toml", "characters/character.schema.json"],
  },
  "concept:character-outfits": {
    keywords: [
      "define character outfits", "outfit image folders", "disguise stages",
      "outfit series in toml", "transition footage",
    ],
    related: ["concept:character-files", "tag:outfit", "tag:outfit_request"],
    evidence: [...EV_OUTFIT, "characters/character.schema.json"],
  },
  "concept:media-selection": {
    keywords: [
      "image selection is slow", "cycle images without searching",
      "slideshow from a folder", "search once per scene", "how images are chosen",
      "media search tester", "why did it pick this image",
    ],
    related: ["tag:media", "tag:media_next", "fn:media_video", "tag:shot", "tag:outfit", "recipe:right-image-for-the-moment"],
    evidence: [...EV_MEDIA, ...EV_SHOT],
  },
  "concept:relationship-stats": {
    keywords: [
      "standing and willing", "character changes over time", "betrayal consequences",
      "earn a character's trust", "character reacts differently", "how many times met",
    ],
    related: ["tag:stat", "tag:llm_scoring", "concept:character-files", "concept:persistence", "recipe:custom-stats"],
    evidence: [...EV_STATS, "characters/aria_vale_base/aria_vale_base.toml"],
  },
  "concept:memory-system": {
    keywords: [
      "how memory works", "characters remember across sessions",
      "witness isolation", "what characters know",
      "which lines are remembered", "quoted line remembered", "monologue remembered",
    ],
    related: ["tag:memory_event", "tag:memory_recall", "tag:no_memory", "tag:room"],
    evidence: [...EV_MEMORY, ...EV_SALIENT],
  },
  "concept:player-identity": {
    keywords: [
      "does the character know my name", "player identity resolution",
      "anonymous player", "character sheet",
    ],
    related: ["var:_player_name", "var:_player_unknown", "tag:input_var"],
    evidence: EV_IDENTITY,
  },
  "concept:names-and-pronouns": {
    keywords: [
      "character pronouns in story text", "he or she in narration", "first name",
      "last name", "non-binary character", "they them", "neopronouns",
      "recast a character", "player pronouns in text",
    ],
    related: [
      "concept:character-files", "concept:player-identity", "var:_player_pronouns",
      "block:characters", "diag:slot-word-verb-after-pronoun", "diag:slot-word-unknown-owner",
    ],
    pitfalls: [
      "`{x.her}` / `{x.his}` always mean the possessive (\"her coat\"): write `{x.him}` / `{x.them}` for \"saw her\" and `{x.hers}` / `{x.theirs}` for \"it's his\".",
      "Keys swap pronouns, never verbs: `{x.She} is` reads \"They is\" — put the name before a present-tense verb, or use past tense / a modal after a pronoun key.",
    ],
    evidence: ["stories/conformance_slot_words_test", "src/lib/pronounForms.ts"],
  },
  "concept:multi-file-stories": {
    keywords: [
      "INCLUDE", "split a story into several files", "chapters in separate files",
      "more than one ink file", "include another file", "shared functions file", "long story",
    ],
    related: [
      "diag:include-path", "diag:include-placement", "diag:include-not-found",
      "diag:include-outside-story", "diag:include-file-content", "diag:ink-file-not-included",
      "block:characters",
    ],
    pitfalls: [
      "`INCLUDE` lines go in the main file only, above its first knot. An included file can't include another.",
      "Above its first knot an included file holds only `VAR`, `CONST`, `LIST`, `EXTERNAL` and `STORY_STAT` lines. The CHARACTERS block and the story metadata VARs stay in the main file.",
      "The path is relative to the story folder and must match the file's spelling exactly, including upper/lower case.",
      "Check the MAIN file; its included files are checked with it.",
    ],
    evidence: ["stories/conformance_include_test", "src/lib/conformance"],
  },
  "concept:hud-buttons": {
    keywords: [
      "stuck in a loop", "hud button does nothing", "leave a loop from a button", "-> DONE",
      "how an action knot ends", "button moves the story", "-> DONE vs -> END",
    ],
    related: ["tag:hud_action", "fn:hud_route", "tag:hud_clear", "tag:hud_output"],
    pitfalls: [
      "End an action knot with `-> DONE`. A plain `-> knot` there runs that knot as a toast and leaves the player where they were.",
      "Move the player with `~ hud_route(\"knot\")` then `-> DONE`, or with a direct button: `# hud_action: id, Label, -> knot`.",
      "`->->` in an action knot is a runtime error that stops the story responding. `-> END` there does not end the story.",
    ],
    evidence: [...EV_HUD, "stories/_showcase"],
  },
  "concept:showcase-sample": {
    keywords: [
      "example of a feature", "working example", "sample story", "showcase", "which file shows",
      "see a timer example", "see a QTE example", "see a media example", "see a monologue example",
    ],
    related: ["concept:multi-file-stories"],
    pitfalls: [
      "Open ONE file of the sample, the one the table names. Never read the whole story.",
    ],
    evidence: ["stories/_showcase", "src/lib/showcaseWings.test.ts"],
  },
  "concept:persistence": {
    keywords: [
      "what survives between sessions", "save data", "persistent variables",
      "story stat counters",
    ],
    related: ["tag:stat", "concept:memory-system"],
    pitfalls: [
      "ONLY character stats, .mv2 memory, and STORY_STAT survive sessions — plain VARs reset.",
    ],
    evidence: [...EV_STATS, ...EV_STRING_STAT],
  },
  "concept:lifecycle": {
    keywords: [
      "sticky vs per-beat tags", "when tags clear", "tag lasts how long",
    ],
    related: ["concept:grammar"],
    evidence: ["src/lib/inkTagRegistry.test.ts"],
  },
  "concept:grammar": {
    keywords: [
      "tag value syntax", "variable expansion in tags", "duration format",
      "dollar sign variables",
    ],
    related: ["concept:lifecycle", "diag:duration-suffix"],
    pitfalls: [
      "`$var$` in prose TAGS, `{var}` in TEXT. Never `${var}` and never `{var}` inside tags.",
      "The pipe `|` works only inside `{ }` (sequences, conditionals). In tags, prose and choice text use `—`, or `\\|` for a literal pipe.",
    ],
    evidence: ["src/lib/inkTagRegistry.test.ts"],
  },
  "concept:dialogue-scenes": {
    keywords: [
      "how scenes work", "knots and beats", "structure a conversation scene",
      "scene basics",
    ],
    related: ["tag:beat", "tag:speaker", "tag:max_exchanges", "recipe:first-conversation-scene"],
    evidence: EV_FLOW,
  },

  // ── Diagnostics (prose = the checker helpId page body) ───────────────────
  "diag:unknown-tag": {
    summary: "Tag is not part of the Agentic Ink surface.",
    prose:
      "The tag key is not in the registry — usually a typo (`# speakr:`) or an invented tag. Unknown tags warn and are IGNORED at runtime, so the line plays without the intended effect. Look the correct name up under reference/tags/ (or search index.md); never invent tag names. Need a tag of your own (a note, a marker for your tools)? Start it with `x_` (`# x_todo: tighten this beat`) — that namespace is yours, never warns, and will never become a framework tag.",
  },
  "diag:reserved-tag": {
    summary: "Tag name is reserved for a future release and does nothing today.",
    prose:
      "The name is frozen for a future feature (see reference/reserved.md) but has NO behavior in this release. Remove it — a story that appears to depend on it will silently not do what it promises. A misspelled tag under a reserved prefix (`# media_tranistion:`) is reported here too, with the nearest real name. For a note of your own, start the tag with `x_`.",
  },
  "diag:reserved-block-name": {
    summary: "Block comment header in capitals is not a block this version reads.",
    prose:
      "A block comment whose first line is a name in capitals followed by a colon is how a story declares structured data: `/* CHARACTERS: */`, `/* STYLES: */`, `/* THEMES: */` and `/* WHEELS: */`. Any other name in capitals of that shape is reserved: it is a plain comment today and does nothing, and a later version may give it a meaning. Usually it is a misspelled block name (`CHARACTER:` for `CHARACTERS:`), so the block you meant is being ignored. For a note of your own, write the header in lower case or use `//` lines; `TODO:`, `FIXME:`, `NOTE:` and `NOTES:` are always yours.",
  },
  "diag:reserved-enum-value": {
    summary: "Enum value name is reserved but its behavior is not built.",
    prose:
      "The value's NAME is part of the frozen grammar but its behavior does not exist yet. Pick one of the implemented values listed on the tag's reference page.",
  },
  "diag:bad-enum-value": {
    summary: "Value is not in the tag's allowed set.",
    prose:
      "This tag takes a closed set of values; the reference page for the tag lists them. Check spelling — enum values are exact, lowercase matches.",
  },
  "diag:duration-suffix": {
    summary: "Durations take a preset name or bare seconds — unit suffixes are illegal.",
    prose:
      "Write a preset (`very_short`, `short`, `medium`, `long`, `very_long`, `marathon` — the player's own range for each, set in Settings → You → Timers) or, when the story states an exact time, bare seconds (`# timer: 5`) — never `10s`, `10sec`, or `2m`. The suffix makes the value unparseable and the tag is dropped.",
  },
  "diag:bad-number": {
    summary: "Value is not a valid number for this tag (or is out of range).",
    prose:
      "The tag expects a number (some integer-only, some range-bounded — see its reference page). Remove stray characters and check the allowed range.",
  },
  "diag:bad-boolean": {
    summary: "Value must be true or false (or the bare tag for true).",
    prose:
      "Boolean tags accept `true`, `false`, or the bare tag with no value (which means true). Anything else is dropped.",
  },
  "diag:bad-divert": {
    summary: "Value must be a divert of the form `-> knot_name`.",
    prose:
      "This tag routes somewhere, so its value must be `-> knot_name` (a real knot or knot.stitch). Also: never put `->` inside a STRING argument to a function — pass the bare stitch name instead.",
  },
  "diag:delta-expr-reserved": {
    summary: "Invalid delta expression.",
    prose:
      "Deltas follow `('+'|'-'|'=')(N | NdM | ran(a,b))` — e.g. `+5`, `-2`, `=10`, `+1d6`, `+ran(1,3)`. `# stat:` accepts the full grammar; `# outfit_series:` only plain `+N` / `-N` / `N`.",
  },
  "diag:reserved-var-prefix": {
    summary: "VAR name starts with a framework-reserved prefix.",
    prose:
      "Prefixes `last_`, `wheel_`, `qte_`, `media_playlist_`, `_story_stat_`, `_agentic_`, and `_player_` belong to the framework (result vars, config, identity) — and so does EVERY VAR that starts with `_`. Rename your VAR (for a `_` name, just drop the leading underscore). The sanctioned `_` names are yours to set: the story metadata VARs (`_title`, `_description`, `_author`, `_version`, `_agentic_ink_schema`, `_tags`, `_estimated_minutes`, `_compatible_characters`, `_content_warnings`, `_direction`, `_secret_cast`, `_llm_url`, `_llm_sha256`, `_memory_scope`, `_memory_outcome`), the identity vars (`_player_name`, `_player_pronouns`, `_player_persona`, `_player_known`, `_player_unknown`), and `_direction_<slot>`.",
  },
  "diag:reserved-identifier": {
    summary: "Identifier is reserved for the game-primitives layer.",
    prose:
      "`DICE`, `DECK`, `CARD`, `BOARD`, `GAME`, `DISPLAY`, `TURN`, `MODULE` and `ACTIVITY` are reserved names, in any letter case (`VAR turn` warns too). Pick another identifier, such as `turn_number` or `whose_turn`.",
  },
  "diag:reserved-external": {
    summary: "EXTERNAL declaration collides with a framework or reserved function.",
    prose:
      "The name is either a framework external (declared for you — delete your line) or reserved for the future (`audio_*`, `game_*`, …) — rename your function. The same names can't be reused by your own Ink functions, knots, or stitches either: that is a load error, because Ink would mix your definition up with the built-in.",
  },
  "diag:reserved-function-prefix": {
    summary: "Your function (or EXTERNAL) uses a framework function-family prefix.",
    prose:
      "Future framework functions are only ever added under the family prefixes `media_`, `timer_`, `metronome_`, `pacing_`, `qte_`, `screen_`, `audio_`, `hud_`, `dialogue_`, `input_` (and `game_`, which is an error). If a later release adds a built-in with your function's exact name, Ink treats your function as the built-in's fallback and the built-in silently wins. Rename it with your own prefix (`my_fade` rather than `screen_fade_slow`). Knot and stitch names are not affected.",
  },
  "diag:bad-path": {
    summary: "# media_from: must be story-relative — absolute paths and URL schemes are rejected.",
    prose:
      "Use a story-relative subfolder (`# media_from: gallery`) or a declared slot name. Absolute paths and schemes would escape the story's media sandbox, so the value is ignored and the search falls back to all folders.",
  },
  "diag:unsupported-media-format": {
    summary: "File extension is not a supported image or video format.",
    prose:
      "Supported: png, jpg, jpeg, webp, gif, bmp, avif (images); mp4, webm, mov (video). TIFF, HEIC and JPEG XL are not — at least one OS can't display them — and the player shows a \"Can't decode\" notice instead of the file. Convert the file or reference a supported one. For video that plays everywhere, use MP4 with H.264 (8-bit 4:2:0) or WebM with VP9.",
  },
  "diag:bad-media-effect": {
    summary: "# media_effect: names an effect the player does not know, or a strength it cannot read.",
    prose:
      "The value is a list of effects, separated by spaces or commas, each with an optional strength in parentheses: `grayscale`, `grayscale blur(1px)`, `sepia(0.5), contrast(120%)`. Known effects: sepia, blur, grayscale, brightness, contrast, invert, saturate. A bare name uses its built-in strength (blur = 3px). blur takes a pixel length (a unitless number means px); the others take a number or a percentage. Unknown names and unreadable strengths are dropped at play time with a Transparency warning; the rest of the list still applies.",
  },
  "diag:media-video-not-video": {
    summary: "~ media_video() was given an image file, or a # media_type: other than video.",
    prose:
      "media_video() only ever plays a video (mp4, webm, mov): it searches videos by their .txt sidecar and filename, and ignores # media_type:. An image filename can never play through it, and a `# media_type: photo` before it contradicts the call. Use ~ media() for images — animated GIF and WebP are images too, and loop on their own (# media_loop: controls videos only).",
  },
  "diag:pause-looks-like-ms": {
    summary: "~ pacing_pause() was given a number over 60 — it takes seconds, not milliseconds.",
    prose:
      "Every time value in Ink is seconds, and decimals are allowed: `~ pacing_pause(2)` is two seconds, `~ pacing_pause(0.75)` three quarters of one. A value like `2000` is read as 2000 seconds (over half an hour). Divide by 1000.",
  },
  "diag:once-only-choice-loop": {
    summary: "A revisitable knot's choices are all once-only `*` — a return visit runs dry and ends the story.",
    prose:
      "The knot is in a divert cycle (players can come back), but every choice uses `*`, which is consumed after one use. The second visit finds no content and the story ends. Use `+` for choices in hubs and menus that should reappear.",
  },
  "diag:transition-knot-exit": {
    summary: "An outfit-transition knot must end with a plain unconditional `-> knot` line.",
    prose:
      "That final divert is the SKIP exit: a character without transition media jumps straight there. Without it the skip fails open and the knot plays anyway (with no image). End the knot with one unconditional `-> destination`.",
  },
  "diag:transition-knot-logic": {
    summary: "Logic inside a transition knot diverges between play and skip.",
    prose:
      "Skipped transition knots execute nothing, so `~` logic inside them runs only for characters who HAVE the media — state silently forks. Keep transition knots presentation-only; do state changes before or after.",
  },
  "diag:transition-knot-empty": {
    summary: "A transition knot has no playable content.",
    prose:
      "With no content, the transition image would flash on the contentless-knot tag flush and clear immediately. Give the knot at least a beat or one prose line.",
  },
  "diag:undeclared-theme": {
    summary: "# theme: names a theme with no /* THEMES: */ declaration.",
    prose:
      "Theme names are declared in the /* THEMES: */ block and matched literally. Declare the theme or fix the spelling; until then the tag is ignored and the current theme keeps.",
  },
  "diag:bad-theme-value": {
    summary: "A THEMES block property or value is invalid.",
    prose:
      "The named property or its value is not valid theme syntax; the property is ignored. See reference/blocks/themes.md for the accepted properties and value forms.",
  },
  "diag:undeclared-wheel": {
    summary: "# wheel: names a preset with no /* WHEELS: */ declaration.",
    prose:
      "Wheel preset names are declared in the /* WHEELS: */ block and matched literally. Bare `# wheel:` (empty value) is the documented reset to the automatic default.",
  },
  "diag:bad-wheel-value": {
    summary: "A WHEELS block line or property is invalid.",
    prose:
      "Wheel presets use 2-space indent for the wheel name (`  name:`) and 4-space for properties (`    key: value`). Quoted position values are verbatim; unquoted ones are LLM hints — which conflict with `static`. The invalid property is ignored.",
  },
  "diag:wheel-slot-misplaced": {
    summary: "# wheel_slot: only works on a choice line, inside the bracket or on bare choice text.",
    prose:
      "The tag pins an Ink CHOICE to a wheel position; on a content line it does nothing, and after the closing `]` it silently fails to attach. Write it like `* [Get in # wheel_slot: right]`.",
  },
  "diag:timer-settings-without-timer": {
    summary: "A timer option tag has no # timer: creating a timer in this knot.",
    prose:
      "`# timer_style:`, `# timer_fail:` and friends configure a countdown — but nothing arms one here, so nothing will fire. Add `# timer: <name>` or the gate form `# timer: short -> target` to the segment that should start it.",
  },
  "diag:conversation-pause-before-choices": {
    summary: "A `...` sits between a conversation beat and its choices.",
    prose:
      "A `...` after a conversation beat lets the player talk first, then waits for Continue. But Ink only builds the buttons that follow one step past the pause, so they stay hidden for the whole conversation. When a scene has buttons, the buttons are the way forward — remove the `...` and let `# show_choices:` decide when they appear.",
  },
  "diag:pause-beat-default-exchanges": {
    summary: "A beat followed by `...` has no # max_exchanges: — it is a 3-exchange conversation.",
    prose:
      "Without `# max_exchanges:` a beat is a conversation with the default of 3 replies, and a `...` after a conversation waits until the player has talked or pressed Continue. For one line and a tap, add `# max_exchanges: 0` to the beat. For a conversation, write the count you mean so the scene reads the way it plays.",
  },
  "diag:infinite-conversation-no-exit": {
    summary: "`# max_exchanges: infinite` with no way out of the conversation.",
    prose:
      "An unlimited conversation needs an exit the player can take: a `...` after the beat (it adds a Continue control), a choice in the knot (with `# show_choices: always`), an `# after_exchanges:` cut, or a timer. Without one the player can talk forever and the story never moves on.",
  },
  "diag:media-count-orphan": {
    summary: "# media_count: with no search in the knot does nothing.",
    prose:
      "`# media_count:` tells a `# media:` description search (or a `~ media()` call) how many hits to keep as the playlist. With no search in the same knot nothing consumes it. Put it on the beat that searches, or remove it.",
  },
  "diag:hud-cooldown-bad-value": {
    summary: "A # hud_cooldown: has no usable seconds, or its message holds { } or |.",
    prose:
      "`# hud_cooldown: id, seconds` (optionally `, message`) needs a number of seconds above zero — `5`, `2.5`, not `5s` or `soon` — or the tag is ignored. The message is free text but can't contain `{`, `}` or `|` (Ink tags don't take them): write the seconds left as `[time]`, e.g. `# hud_cooldown: flip, 5, Coin is back in [time]s`.",
  },
  "diag:hud-unknown-id": {
    summary: "A HUD tag names a button no # hud_action: declares.",
    prose:
      "`# hud_cooldown:`, `# hud_enable:` and `# hud_disable:` match a button by the id in its `# hud_action: id, Label, knot`. An id that no `# hud_action:` in the story declares never matches, so the tag does nothing (a console warning at play time is the only sign). Fix the spelling, or declare the button.",
  },
  "diag:include-path": {
    summary: "An INCLUDE path isn't a plain path inside the story folder.",
    prose:
      "`INCLUDE` takes one path, relative to the story folder (the folder the main `.ink` file is in): `INCLUDE chapters/one.ink`. Use `/` between folders. Names may use letters, digits, `_`, `-` and `.` only, and the file must end in lowercase `.ink`. Not allowed: quotes, backslashes, a leading `/` or `~`, a drive letter or any `:`, `..` or `./`, a name starting with `.`, spaces, non-ASCII letters, more than 4 folder levels, a Windows device name (`con`, `nul`, `com1`…), and the main-file names (`<folder>.ink`, `main.ink`, `story.ink`). A bare `INCLUDE` with no file name is the same error. The message names what is wrong with the path as written; fix the path, and move the file if it sits outside the story folder.",
  },
  "diag:include-placement": {
    summary: "An INCLUDE is in the wrong place, or names a file twice.",
    prose:
      "Every `INCLUDE` line goes at the top of the story's main file, above its first knot. Below a knot, or inside an included file, it is an error (stock Ink would read the file and then drop it without a word). A file can be included once: the same path twice, or two paths that differ only by upper/lower case, is an error. A line of story text can't start with the word `INCLUDE` either, because the compiler reads it as an INCLUDE: reword it.",
  },
  "diag:include-not-found": {
    summary: "The file an INCLUDE names can't be read from the story folder.",
    prose:
      "The path is fine but there is no readable file there. Check the spelling, including upper/lower case: `INCLUDE chapter.ink` does not match a file named `Chapter.ink` on any OS, so the story behaves the same on macOS, Windows and Linux (the message gives the name on disk). The target must be a regular file holding UTF-8 text, not a folder.",
  },
  "diag:include-outside-story": {
    summary: "An INCLUDE would read a file outside the story folder.",
    prose:
      "An included file must really be inside the story folder. A symbolic link is refused, and so is a file reached through a linked folder, whatever it points to: a downloaded story could otherwise show any file on the computer as story text. Copy the file into the story folder. (The story folder itself may be a link.)",
  },
  "diag:include-limits": {
    summary: "The story has too many included files, or they are too large.",
    prose:
      "A story may INCLUDE up to 100 files. Each included file may be up to 1 MB, and the main file plus all included files up to 4 MB together. That is far more text than a story needs; a file over the limit is usually not a story file.",
  },
  "diag:include-file-content": {
    summary: "An included file holds something that belongs in the main file or in a knot.",
    prose:
      "Above its first knot an included file may hold only declarations: `VAR`, `CONST`, `LIST`, `EXTERNAL` and `STORY_STAT` lines, plus comments and blank lines. Story text, tags, diverts and logic go inside a knot (in stock Ink they would run at the INCLUDE line, at the very start of the story). The `CHARACTERS`, `STYLES`, `THEMES` and `WHEELS` blocks and the story metadata VARs (`_title`, `_agentic_ink_schema`, `_tags`, …) belong in the main file: the launcher reads them there and would ignore them here. A file can't end inside a `/*` comment.",
  },
  "diag:include-not-loaded": {
    summary: "The checker was given a main file without the files it INCLUDEs.",
    prose:
      "The story has an `INCLUDE` line but the included file was not handed to the compiler. Run the checker on the story's main `.ink` file inside its story folder, so the included files can be found next to it: `agentic-story check stories/my_story/my_story.ink`. If the message says the loader and the compiler disagree, that is a bug in the app, not in the story: report it with the story's INCLUDE lines.",
  },
  "diag:ink-file-not-included": {
    summary: "An .ink file is in the story folder but no INCLUDE names it.",
    prose:
      "Only the main file and the files it INCLUDEs are part of the story. Another `.ink` file in the folder is not loaded: its knots don't exist as far as the story is concerned, and a divert to one of them is an error. Add `INCLUDE <path>` for it at the top of the main file, or delete or move the file if it is a leftover. Files under the story's `characters/` folder are not reported.",
  },
  "diag:reply-decide-without-options": {
    summary: "# on_reply: decide has no goals to listen for.",
    prose:
      "`# on_reply: decide` checks each line the player sends against the `# option:` lines on the SAME beat. With none, every line gets the ordinary reply and the tag does nothing. Add one `# option: label, what the player does -> stitch` per goal, next to the `# on_reply:` tag (options in another stitch do not count — the tags ride with their own beat).",
  },
  "diag:reply-goal-unknown-target": {
    summary: "A conversation goal points at a knot or stitch that does not exist.",
    prose:
      "The `-> target` at the end of an `# option:` is a tag value, so Ink never checks it. A misspelled target means the goal is met and nothing plays; the line falls back to the ordinary reply. Name a stitch of the same knot (to answer and return) or another knot (to leave the conversation).",
  },
  "diag:reply-decide-without-conversation": {
    summary: "# on_reply: decide is on a beat the player never answers.",
    prose:
      "Goals are judged on the lines a player sends in a conversation. A speak-once beat (`# max_exchanges: 0`) takes no lines, so no goal can ever be met: give the beat a reply budget (`# max_exchanges: 5`) or move the tag to the conversation beat. In a monologue the player interjects instead — use `# max_interrupts:` with `# on_interrupt: decide`.",
  },
  "diag:bad-timer-idle-value": {
    summary: "# timer_idle: needs `N -> stitch` with a positive duration.",
    prose:
      "The idle timer counts true player silence and needs both a duration and a destination: `# timer_idle: short -> nudge`. Duration follows the normal rules (a preset — the player's range — or bare seconds for an exact time; no suffixes).",
  },
  "diag:bad-knot-name": {
    summary: "Knot/stitch name starts with a digit (or is otherwise unusable).",
    prose:
      "Ink compiles digit-leading names, but the runtime flow-tracker only recognises names beginning with a letter or `_` — the scene becomes invisible to name-based features. Rename (`stage_2` not `2stage`). Also never start a stitch name with `function`.",
  },
  "diag:decide-without-options": {
    summary: "# decide: and # option: only work as a pair in the same knot.",
    prose:
      "`# decide: <input>` classifies the input against the `# option:` lines in the same knot; either half alone is ignored. Add one `# option: label, description [-> knot]` per branch, and keep an explicit `chat` option for open conversation.",
  },
  "diag:mark-without-monologue": {
    summary: "# mark: lines only shape a monologue — this knot is a conversation.",
    prose:
      "`# mark:` lines are the outline a monologue follows. The runtime reads them only on a `# type: monologue` beat; on a conversation beat they are ignored. Add `# type: monologue` to the knot — it is knot-scoped, so every monologue knot declares it.",
  },
  "diag:mark-bracket-syntax": {
    summary: "The trailing [...] on this mark is not a valid override block, so it stays in the text.",
    prose:
      "A mark's overrides ride in a TRAILING `[key: value, …]` with the keys `words` (soft words per statement), `statements` (pin this mark's share) and `hold` (seconds before its first statement). Anything else in a trailing bracket — a typo'd key, a non-number — is left in the mark text and reaches the LLM as words. Fix the block or drop it.",
  },
  "diag:monologue-plan-overflow": {
    summary: "The outline needs more statements than # max_statements: allows.",
    prose:
      "Every verbatim mark takes one statement, every `[statements: N]` pin takes N, and every other mark needs at least one. When that sum exceeds `# max_statements:`, the runtime grows the count so the whole outline plays. Raise the count or trim the outline so the authored number is the real one.",
  },
  "diag:bad-gap-value": {
    summary: "# gap: takes a duration preset or seconds as a plain number, optionally followed by `locked`.",
    prose:
      "`# gap: very_short` auto-plays the next statement after a wait drawn from the player's very-short range (Settings → You → Timers; 1–3 s by default), once it has been generated; a tap never hurries it. End the monologue with a `...` so its last line waits for the player's tap. Prefer a preset so players control the pace; write plain seconds (`# gap: 3`) only when the story needs an exact time. `locked` is accepted and changes nothing. Unit suffixes (`3s`, `500ms`) are not allowed — tag durations are plain seconds, decimals welcome.",
  },
  "diag:on-goal-without-goal": {
    summary: "# on_goal: needs a # goal: to judge against.",
    prose:
      "During a monologue, each interjection is first judged against the beat's `# goal:`; when it is met, `# on_goal: -> knot` leaves the speech. Without a `# goal:` nothing is judged and the divert can never fire. Add `# goal: <what the player must clearly express>`.",
  },
  "diag:monologue-divert-unknown-knot": {
    summary: "The exit divert names a knot that does not exist in this file.",
    prose:
      "`# on_goal: -> knot` and `# on_interrupt: -> knot` are taken at runtime with no compile-time check from Ink (they are tag values, not Ink diverts). A misspelled target is a dead exit: the interjection is consumed and nothing happens. Name an existing knot or stitch.",
  },
  "diag:interrupt-handler-without-budget": {
    summary: "# on_interrupt: can never fire without a # max_interrupts: budget.",
    prose:
      "The Interject box is hidden by default. `# max_interrupts: N` (N > 0) on the monologue's knot shows it and allows N interjections; each one runs the `# on_interrupt:` lane. Without the budget the handler is dead text.",
  },
  "diag:interrupt-decide-without-options": {
    summary: "# on_interrupt: decide has nothing to classify against.",
    prose:
      "`decide` grades the interjection against this knot's `# option: label, description -> knot` lines and takes the winner's divert; with no options every interjection falls to the acknowledge-and-resume lane. Add one option per branch — and remember no verdict resumes the speech, so you do not need a catch-all option.",
  },
  "diag:decide-var-same-knot": {
    summary: "The decide result variable is read in the same knot that sets it — it still holds the previous value.",
    prose:
      "`{decide_var …}` in the same knot is evaluated BEFORE the # decide: handler writes it (same Continue). Route with per-option `-> knot` diverts instead, or branch on the variable in a knot this one diverts to.",
  },
  "diag:outfit-request-without-unresolved": {
    summary: "# outfit_request: requires an # on_unresolved: clarification divert (and vice versa).",
    prose:
      "An ambiguous request or selector failure needs somewhere to go — without `# on_unresolved: -> knot`, it falls through with empty result VARs. In that knot, ask the player ONE focused follow-up.",
  },
  "diag:outfit-menu-var-same-knot": {
    summary: "The menu's <slot>_request_* VARs are read in the same knot that opens the menu — they still hold the previous pick.",
    prose:
      "Everything in the `# outfit_menu:` knot is evaluated on the same Continue, BEFORE the handler writes the pick. Put the tag on a contentless logic knot (`tags + -> confirm_knot`) and read `$<slot>_request_label$` / `$<slot>_request_desc$` in the destination knot.",
  },
  "diag:outfit-hardcoded": {
    summary: "A player-cast slot's outfit VAR is compared to a literal name — one character's outfit data copied into the story.",
    prose:
      "A story works with any character the player casts, and each character's outfits, labels, and series stages are its own data. Comparing `<slot>_request_label`, `<slot>_request_outfit`, `<slot>_outfit`, or `<slot>_outfit_label` to a name read from a character file only matches that one character. Don't list outfits or stages in the story. Commit the player's pick with `# outfit: $<slot>_request_outfit$` (it starts a series at stage 1), advance stages with `# outfit_series: +1` or a transition knot, show the pick with `$<slot>_request_label$`, and branch on `<slot>_outfit_index` / `<slot>_outfit_count` / `<slot>_outfit_at_end`. Comparing against `\"\"` (nothing picked) is fine. If the story ships its own character, mark its slot `cast: story`.",
  },
  "diag:bad-character-slot": {
    summary: "A CHARACTERS-block line uses an unknown key or a value the key can't take — the line is ignored.",
    prose:
      "Slot keys are `description`, `default`, `name`, `tags`, `personality`, `temperature`, `pronouns`, `first_name`, `last_name`, `cast` (story or player), `secret` (true or false), `requires` (outfit, staged_outfit, transitions — comma list) and `min_stages` (a whole number). Keys are snake_case, one per line, indented four spaces under the slot.",
  },
  "diag:slot-word-unknown-owner": {
    summary: "`{guard.she}` names a slot the CHARACTERS block never declares — the line fails to compile.",
    prose:
      "Name and pronoun keys work on a declared slot (`{vendor.she}`, `{vendor.first_name}`) or on the player (`{player.she}`). Check the slot's spelling against the CHARACTERS block, or declare the slot. A knot with that name is left alone, since `{knot.stitch}` is an ordinary Ink read count.",
  },
  "diag:slot-word-verb-after-pronoun": {
    summary: "A pronoun key is followed by a verb that only fits she/he — a they/them character reads \"they is\" or \"they raises\".",
    prose:
      "Pronoun keys swap the pronoun, never the verb after it. `{vendor.She} is tired` prints \"They is tired\" for a they/them character, `{vendor.she}'s` prints \"they's\", and `{vendor.She} raises` prints \"They raises\". Put the name before a present-tense verb (`{vendor.first_name} is tired`), or use a verb that never changes: past tense (`{vendor.She} looked tired`) or a modal (`{vendor.she}'ll`, `{vendor.she}'d`, `{vendor.She} can`). The check is a heuristic: it looks at the one word after the key.",
  },
  "diag:slot-requirement-undeclared": {
    summary: "A slot is driven by outfit tags or VARs that need more than its `requires:` declares.",
    prose:
      "The launcher sorts characters that meet a slot's `requires:` to the top of the picker. When the story uses `# outfit_series:` or `<slot>_outfit_count` (a staged outfit) or `# outfit_transition` (transitions) on a slot that doesn't declare it, players get no hint which of their characters can actually play the part. Add the named level to the slot. Checked only once the block uses a casting key; targets resolve by `_for` tag, the segment's `# speaker:`, or the only slot.",
  },
  "diag:checkpoint-empty-label": {
    summary: "# checkpoint: has no label — the slot name falls back to the internal knot name.",
    prose:
      "The label is what the player sees in the Continue dialog's chapter list and on the death screen's Continue button. Without one, the internal knot id shows instead. Give every checkpoint a player-facing chapter name.",
  },
  "diag:checkpoint-duplicate-label": {
    summary: "Two checkpoint labels land in the same save slot — reaching either overwrites the other.",
    prose:
      "Labels are slugged to `checkpoint_<slug>` slot names, and the slug is the checkpoint's identity: `Chapter One` and `chapter one!` are the SAME slot. That is the overwrite contract working as designed for the same checkpoint reached again — but two different story moments sharing a slug silently clobber each other. Make labels unique per story.",
  },
  "diag:checkpoint-in-death-knot": {
    summary: "# checkpoint: shares a knot with # death: — the checkpoint would capture the fatal beat and is skipped.",
    prose:
      "A checkpoint written at the death beat would resume the player straight back into dying. The runtime skips the write, so the tag does nothing there. Put the checkpoint in the knot BEFORE the danger.",
  },
  "diag:death-missing-end": {
    summary: "The # death: knot never diverts to END — the death screen expects the story to end.",
    prose:
      "The death screen shows at the END settle, after the knot's prose plays. End the death knot with `-> END`. (If it doesn't, the runtime warns and shows the screen at the next settle anyway — but timers, media, and choices in the meantime are undefined territory.) This check is a line-scan heuristic; a death knot that routes through a second knot to END false-positives and can be ignored.",
  },
  "diag:death-hint-orphan": {
    summary: "# death_hint: has no # death: in its knot — the hint never renders.",
    prose:
      "The hint only appears under the death message on the death screen. Put `# death_hint:` in the same segment as its `# death:`.",
  },
  "diag:story-stat-bad-default": {
    summary: "STORY_STAT default must be a number (counter) or one complete quoted string (persistent text).",
    prose:
      "`STORY_STAT wins = 0` declares a counter; `STORY_STAT cover_name = \"\"` declares persistent text. Anything else (unquoted words, partial quotes) is invalid.",
  },
  "diag:story-stat-text-arith": {
    summary: "A text STORY_STAT cannot be incremented.",
    prose:
      "Stats declared with a quoted default hold text: `.inc`/arithmetic identities do nothing. Use `~ STORY_STAT.set(\"name\", value)` to store and `.set(\"name\", \"\")` to clear.",
  },
  "diag:story-stat-hardcoded-text": {
    summary: "A built-in numeric counter was re-declared with a text default.",
    prose:
      "`times_played`, `times_died`, and `times_completed` are built-in numeric counters; shadowing one with a string default is confusing and won't do what either declaration promises. Pick another name for your text stat.",
  },
};

export const BLOCK_ENTRIES: readonly StaticDocEntry[] = [
  {
    id: "block:characters",
    name: "/* CHARACTERS: */",
    docPath: "reference/blocks/characters.md",
    summary: "Declare the story's character slots (the only way to cast characters).",
  },
  {
    id: "block:styles",
    name: "/* STYLES: */",
    docPath: "reference/blocks/styles.md",
    summary: "Declare custom inline text styles (@name@…@@) beyond the built-in voices.",
  },
  {
    id: "block:themes",
    name: "/* THEMES: */",
    docPath: "reference/blocks/themes.md",
    summary: "Declare named UI themes the story switches with # theme:.",
  },
  {
    id: "block:wheels",
    name: "/* WHEELS: */",
    docPath: "reference/blocks/wheels.md",
    summary: "Declare word-wheel presets the story switches with # wheel:.",
  },
];

export const CONCEPT_ENTRIES: readonly StaticDocEntry[] = [
  {
    id: "concept:slots-vs-characters",
    name: "Story slots vs. library characters",
    docPath: "reference/concepts/slots-vs-characters.md",
    summary: "Slots are roles a story declares; library characters are permanent people (own TOML, stats, memory) the player binds into them.",
  },
  {
    id: "concept:character-files",
    name: "Creating a character file",
    docPath: "reference/characters/character-files.md",
    summary: "The character TOML spelled out: folder layout, required/recommended fields, relationship ladders, forward compatibility.",
  },
  {
    id: "concept:character-outfits",
    name: "Defining outfits in the character file",
    docPath: "reference/characters/outfits.md",
    summary: "Outfit tables, image folders, numbered series stages, and transition footage — the character side of the outfit system.",
  },
  {
    id: "concept:media-selection",
    name: "How an image gets picked — and how to keep it fast",
    docPath: "reference/concepts/media-selection.md",
    summary: "The cost ladder (exact file < cycling < shot < semantic search), the search-once-then-cycle pattern, and outfits as the zero-cost way to switch the image pool.",
  },
  {
    id: "concept:relationship-stats",
    name: "Relationship stats — how characters change over time",
    docPath: "reference/concepts/relationship-stats.md",
    summary: "The Know/Feel/Do model: familiar auto-counts meetings, standing/willing move with treatment, ladders turn the numbers into behavior, and stories branch on them.",
  },
  {
    id: "concept:memory-system",
    name: "The memory system",
    docPath: "reference/concepts/memory-system.md",
    summary: "How characters remember: witness-scoped stores, salient events, recall channels, scopes.",
  },
  {
    id: "concept:player-identity",
    name: "Player identity",
    docPath: "reference/concepts/player-identity.md",
    summary: "Who characters think the player is: sheet, story VARs, learned names, denial.",
  },
  {
    id: "concept:names-and-pronouns",
    name: "Names and pronouns in story text",
    docPath: "reference/concepts/names-and-pronouns.md",
    summary: "{vendor.first_name}, {vendor.she}, {vendor.her}, {player.them}: narration that reads right for whoever is cast — any pronoun the author pictures becomes the cast character's word.",
  },
  {
    id: "concept:persistence",
    name: "What persists between sessions",
    docPath: "reference/concepts/persistence.md",
    summary: "Character stats, memory, and STORY_STAT survive; everything else resets.",
  },
  {
    id: "concept:lifecycle",
    name: "Tag lifecycle",
    docPath: "reference/lifecycle.md",
    summary: "Sticky tags persist within a knot; per-beat tags fire once and clear.",
  },
  {
    id: "concept:grammar",
    name: "Tag value grammar",
    docPath: "reference/grammar.md",
    summary: "$var$ expansion, {var} in text, durations, deltas, and where the pipe is allowed.",
  },
  {
    id: "concept:dialogue-scenes",
    name: "Scenes, beats, and conversations",
    docPath: "reference/concepts/dialogue-scenes.md",
    summary: "Scene = knot, beats = stitches; how generated dialogue flows and stops.",
  },
  {
    id: "concept:multi-file-stories",
    name: "Splitting a story into several files (INCLUDE)",
    docPath: "reference/concepts/multi-file-stories.md",
    summary: "The main file INCLUDEs other .ink files from its own folder; what goes in which file, the path rules, and how to check a multi-file story.",
  },
  {
    id: "concept:hud-buttons",
    name: "HUD buttons: how an action knot ends",
    docPath: "reference/concepts/hud-buttons.md",
    summary: "What a HUD press does, why an action knot ends with -> DONE, and how a button moves the player out of a loop (hud_route or a direct -> knot button).",
  },
  {
    // The one "concept" page that is GENERATED (from showcaseWings.ts), so
    // the index of the sample cannot drift from the sample.
    id: "concept:showcase-sample",
    name: "The showcase sample, file by file",
    docPath: "samples/showcase.md",
    summary: "Which file of the showcase sample story demonstrates which feature, so you open one file instead of the whole story.",
  },
];

/**
 * Task recipes — index.json `tasks[]` entries. `fixture` names the
 * stories/<fixture>/ directory the recipe's snippets extract from; the
 * recipe page (docPath) is authored, the code inside it is injected.
 */
export const RECIPES: readonly RecipeDef[] = [
  {
    id: "capture-player-name",
    task: "Ask the player their name, store it, and have characters remember it",
    docPath: "recipes/capture-player-name.md",
    keywords: [
      "ask for a name", "store the name", "characters remember the player",
      "name capture", "introduce yourself", "remember me next time",
    ],
    fixture: "recipe_capture_name",
    teaches: ["tag:input_var", "var:_player_name", "tag:memory_event", "tag:memory_recall"],
  },
  {
    id: "hide-player-identity",
    task: "Make some characters not know who the player is",
    docPath: "recipes/hide-player-identity.md",
    keywords: [
      "stranger", "character doesn't know me", "hidden identity", "unmasking",
      "meet as strangers",
    ],
    fixture: "recipe_hidden_identity",
    teaches: ["var:_player_unknown", "var:_player_known", "concept:player-identity"],
  },
  {
    id: "memorable-moment",
    task: "Mark a big moment so characters bring it up in later sessions",
    docPath: "recipes/memorable-moment.md",
    keywords: [
      "remember this victory", "bring up past events", "memorable scene",
      "callback to earlier", "returning player greeting",
    ],
    fixture: "recipe_memorable_moment",
    teaches: ["tag:memory_event", "tag:memory_recall", "tag:room"],
  },
  {
    id: "flashback-without-memory",
    task: "Play a flashback or tutorial that characters must not remember",
    docPath: "recipes/flashback-without-memory.md",
    keywords: [
      "flashback", "dream sequence", "tutorial not remembered", "cutscene memory off",
    ],
    fixture: "recipe_flashback",
    teaches: ["tag:no_memory", "tag:memory_store", "tag:memory_scope"],
  },
  {
    id: "first-conversation-scene",
    task: "Build a first conversation scene with a character",
    docPath: "recipes/first-conversation-scene.md",
    keywords: [
      "first scene", "basic conversation", "start a dialogue", "hello world story",
      "character talks to player",
    ],
    fixture: "recipe_first_scene",
    teaches: ["tag:speaker", "tag:beat", "tag:max_exchanges", "block:characters"],
  },
  {
    id: "chat-then-choices",
    task: "Let the player chat freely, then show choices",
    docPath: "recipes/chat-then-choices.md",
    keywords: [
      "talk then choose", "choices after conversation", "free chat before options",
    ],
    fixture: "recipe_chat_choices",
    teaches: ["tag:show_choices", "tag:after_exchanges", "tag:goal_choice", "tag:max_exchanges"],
  },
  {
    id: "route-typed-input",
    task: "Branch the story based on what the player types",
    docPath: "recipes/route-typed-input.md",
    keywords: [
      "branch on typed text", "understand what the player wants", "intent routing",
      "classify the answer",
    ],
    fixture: "recipe_decide_routing",
    teaches: ["tag:decide", "tag:option", "tag:decide_var", "tag:input_var"],
  },
  {
    id: "conversation-goals",
    task: "Run an open conversation that listens for goals",
    docPath: "recipes/conversation-goals.md",
    keywords: [
      "open conversation with goals", "listen for what the player says",
      "react when the player compliments", "director controls a free conversation",
      "intent triggers a scene", "multiple goals in one conversation",
      "reveal information when asked", "answer questions about items", "lore on demand",
      "keep facts out of the prompt",
    ],
    fixture: "recipe_conversation_goals",
    teaches: ["tag:on_reply", "tag:option", "tag:after_exchanges", "tag:max_exchanges"],
  },
  {
    id: "planned-monologue",
    task: "Write a monologue that hits your points, with pacing and interruptions",
    docPath: "recipes/planned-monologue.md",
    keywords: [
      "monologue", "villain speech", "interrogation", "character talks at length",
      "say this exact line", "dramatic pause between lines", "let the player interrupt",
      "buttons during a monologue", "walk away mid-speech", "skip the speech",
    ],
    fixture: "recipe_monologue",
    teaches: ["tag:mark", "tag:words", "tag:gap", "tag:max_interrupts", "tag:on_interrupt", "tag:on_goal"],
  },
  {
    id: "revisitable-hub",
    task: "Build a hub menu the player can return to",
    docPath: "recipes/revisitable-hub.md",
    keywords: [
      "hub", "menu scene", "return to the main room", "explore locations",
      "repeatable choices",
    ],
    fixture: "recipe_hub_menu",
    teaches: ["concept:dialogue-scenes", "diag:once-only-choice-loop"],
  },
  {
    id: "custom-stats",
    task: "Track relationship and custom stats that persist between sessions",
    docPath: "recipes/custom-stats.md",
    keywords: [
      "relationship points", "friendship stat", "custom stat", "persistent counter",
      "stats survive restart",
    ],
    fixture: "recipe_stats",
    teaches: ["tag:stat", "concept:persistence"],
  },
  {
    id: "llm-scored-persuasion",
    task: "Score how well the player persuades a character",
    docPath: "recipes/llm-scored-persuasion.md",
    keywords: [
      "persuasion check", "judge the conversation", "roleplay grading",
      "convince the guard",
    ],
    fixture: "recipe_scoring",
    teaches: ["tag:llm_scoring", "tag:score_hints", "tag:score_var", "tag:standing_target"],
  },
  {
    id: "timed-challenge",
    task: "Add a countdown the player must beat",
    docPath: "recipes/timed-challenge.md",
    keywords: [
      "time limit", "countdown pressure", "answer before time runs out", "bomb timer",
    ],
    fixture: "recipe_timer",
    teaches: ["tag:timer", "tag:timer_fail", "fn:timer_cancel", "tag:timer_scope"],
  },
  {
    id: "quick-time-events",
    task: "Add press-the-button quick-time events",
    docPath: "recipes/quick-time-events.md",
    keywords: [
      "quick time event", "reaction challenge", "press button fast", "action sequence",
    ],
    fixture: "recipe_qte",
    teaches: ["fn:qte_prompt", "fn:qte_mash", "tag:qte_attempts", "var:qte_success"],
  },
  {
    id: "right-image-for-the-moment",
    task: "Show the right image for each moment of the scene",
    docPath: "recipes/right-image-for-the-moment.md",
    keywords: [
      "show matching image", "picture per scene", "image search", "photo slideshow",
    ],
    fixture: "recipe_media",
    teaches: ["tag:media", "tag:shot", "tag:media_from", "tag:media_persistent", "tag:media_per_line", "tag:media_count"],
  },
  {
    id: "outfits-and-transitions",
    task: "Give a character outfits and switch between them",
    docPath: "recipes/outfits-and-transitions.md",
    keywords: [
      "change clothes", "outfit switch", "costume change", "appearance stages",
    ],
    fixture: "recipe_outfits",
    teaches: ["tag:outfit", "tag:outfit_series", "tag:outfit_transition", "tag:theme"],
  },
  {
    id: "shape-linear",
    task: "Sketch a new linear story's structure before writing dialogue",
    docPath: "recipes/shape-linear.md",
    keywords: [
      "new story", "outline the scenes", "structure first", "skeleton", "stub",
      "linear story", "plan the flow",
    ],
    fixture: "recipe_shape_linear",
    teaches: ["concept:dialogue-scenes"],
  },
  {
    id: "shape-rounds",
    task: "Sketch a new game with rounds before writing dialogue",
    docPath: "recipes/shape-rounds.md",
    keywords: [
      "new story", "structure first", "skeleton", "stub", "round based game",
      "win or lose", "best of three",
    ],
    fixture: "recipe_shape_rounds",
    teaches: ["concept:dialogue-scenes", "diag:once-only-choice-loop"],
  },
  {
    id: "shape-open-chat",
    task: "Sketch a new open-ended chat before writing dialogue",
    docPath: "recipes/shape-open-chat.md",
    keywords: [
      "new story", "structure first", "skeleton", "stub", "open ended chat",
      "interrogate a character", "debrief", "ask how I did",
    ],
    fixture: "recipe_shape_open_chat",
    teaches: ["tag:max_exchanges", "tag:show_choices"],
  },
];
