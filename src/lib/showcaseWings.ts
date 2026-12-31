/**
 * The showcase sample (`stories/_showcase/`), file by file: which file shows
 * which feature.
 *
 * The showcase is a multi-file story: `_showcase.ink` is the main file and
 * each wing of the museum is a file under `wings/`. This table is the ONE
 * index of it. It drives:
 * - the generated authoring-kit page `samples/showcase.md`;
 * - a "Showcase example" line on the reference page of every tag, function
 *   and variable listed under `teaches`;
 * - the `WING INDEX` comment at the top of `_showcase.ink`, which
 *   `showcaseWings.test.ts` compares against this table line by line.
 *
 * The same test checks that the files here are exactly the files the main
 * file INCLUDEs, and that everything a file is said to teach really occurs
 * in it. So an agent asked for "a timer example" can open one file of a few
 * hundred lines, and this table cannot drift away from the story.
 *
 * Moving an exhibit to another file: move the knots, then update `shows` and
 * `teaches` here and the `WING INDEX` comment, and run `pnpm docs:generate`.
 */

export interface ShowcaseWing {
  /** Path relative to `stories/_showcase/`. The first entry is the main file. */
  readonly file: string;
  /** One line: what the file shows. Copied verbatim into the WING INDEX comment. */
  readonly shows: string;
  /** Search phrases for the kit index (how someone would ask for it). */
  readonly keywords: readonly string[];
  /** Catalog ids (`tag:timer`, `fn:media`, `var:_player_name`) the file demonstrates. */
  readonly teaches: readonly string[];
}

/** Folder of the sample, relative to the AgenticStory folder. */
export const SHOWCASE_DIR = "stories/_showcase";

/** The generated kit page for this table, relative to `authoring-kit/docs/`. */
export const SHOWCASE_DOC_PATH = "samples/showcase.md";

export const SHOWCASE_WINGS: readonly ShowcaseWing[] = [
  {
    file: "_showcase.ink",
    shows:
      "the cast (CHARACTERS block), STYLES, metadata, every VAR and STORY_STAT, the welcome (# memory_recall), the hub menu, the ending (-> END, achievements)",
    keywords: [
      "story setup", "cast declaration", "metadata", "hub menu", "ending a story", "achievements",
      "INCLUDE lines", "returning player welcome",
    ],
    teaches: [
      "block:characters", "block:styles", "tag:speaker", "tag:room", "tag:beat", "tag:max_exchanges",
      "tag:memory_scope", "tag:memory_recall", "tag:input", "concept:multi-file-stories",
    ],
  },
  {
    file: "wings/basics.ink",
    shows:
      "Ink basics: stitches, * and + choices, VAR / temp / CONST, RANDOM, arithmetic, conditionals, text sequences, LIST",
    keywords: ["plain ink", "choices", "variables", "conditionals", "sequences", "lists", "stitches"],
    teaches: [],
  },
  {
    file: "wings/dialogue.ink",
    shows:
      "the Dialogue Wing menu, goal detection (# goal, # goal_choice), the rules-briefing shape with # timer_idle, LLM scoring (# llm_scoring), text styling markup",
    keywords: [
      "goal detection", "rules briefing", "questions and answers", "idle timer", "scoring a conversation",
      "text styling", "yell whisper key term",
    ],
    teaches: [
      "tag:goal", "tag:goal_choice", "tag:show_choices", "tag:timer_idle", "tag:llm_scoring",
      "tag:score_var", "tag:score_range", "tag:score_hints", "tag:standing_target", "tag:trait_observer",
    ],
  },
  {
    file: "wings/conversation.ink",
    shows:
      "a # no_memory flashback with # media_effect, an # input: blocked menu, a conversation with # after_exchanges and wheel axes, conversation goals (# on_reply: decide + # option)",
    keywords: [
      "flashback", "conversation", "hard cutoff", "dialogue wheel axes", "conversation goals",
      "knowledge on demand", "menu with no typing",
    ],
    teaches: [
      "tag:no_memory", "tag:media_effect", "tag:input", "tag:type", "tag:after_exchanges",
      "tag:wheel_x", "tag:wheel_y", "tag:on_reply", "tag:option",
    ],
  },
  {
    file: "wings/monologue.ink",
    shows:
      "monologues: # type: monologue, # mark, # words, # gap, # max_interrupts, # on_interrupt, breakout buttons",
    keywords: ["monologue", "speech", "timed lines", "interject", "break away from a speech"],
    teaches: ["tag:type", "tag:mark", "tag:words", "tag:gap", "tag:max_interrupts", "tag:on_interrupt"],
  },
  {
    file: "wings/small_talk.ink",
    shows:
      "a character who keeps talking while the player decides: hidden rotating timers (# timer_visible: false) between stitches",
    keywords: ["idle chatter", "small talk", "keeps talking while the player decides", "hidden timer", "rotating beats"],
    teaches: ["tag:timer_visible", "tag:timer", "tag:timer_duration", "tag:timer_fail"],
  },
  {
    file: "wings/standing_direction.ink",
    shows: "secret per-character direction: _direction_<slot> VARs and the # direction_<slot> scene override",
    keywords: ["secret", "standing direction", "character brief", "role packet", "mask off reveal"],
    teaches: ["family:direction_"],
  },
  {
    file: "wings/memory.ink",
    shows:
      "salient memories: # input_var, # after_exchanges, # memory_event (read back by # memory_recall in this file's start knot)",
    keywords: ["remember what the player typed", "memory event", "capture typed input", "note for next visit"],
    teaches: ["tag:input_var", "tag:after_exchanges", "tag:memory_event", "tag:show_choices"],
  },
  {
    file: "wings/characters.ink",
    shows: "relationship stats: # stat (built-in and custom), standing() and stat() in conditionals, two speakers",
    keywords: ["relationship stats", "standing", "custom stat", "change how a character feels", "two characters"],
    teaches: ["tag:stat", "fn:clear_media"],
  },
  {
    file: "wings/media.ink",
    shows:
      "images and video: # media, ~ media(), # media_from / # media_not / # media_transition, ~ media_video(), # media_loop, # media_persistent, ~ clear_media()",
    keywords: ["show an image", "background image", "play a video", "media search", "keep an image across scenes", "clear the screen"],
    teaches: [
      "tag:media", "fn:media", "tag:media_from", "tag:media_not", "tag:media_transition",
      "fn:media_video", "tag:media_loop", "tag:media_persistent", "fn:clear_media",
    ],
  },
  {
    file: "wings/outfits.ink",
    shows: "outfits: # outfit, # outfit_transition, # outfit_series, # outfit_menu and the <slot>_request_* VARs",
    keywords: ["outfits", "outfit stages", "outfit transition", "wardrobe menu", "pick from a list"],
    teaches: [
      "tag:outfit", "tag:outfit_transition", "tag:outfit_series", "tag:outfit_menu",
      "tag:outfit_menu_for", "tag:media_next",
    ],
  },
  {
    file: "wings/input.ink",
    shows: "typed input: dialogue_text(), the empty-input fallback, a persistent text STORY_STAT",
    keywords: ["ask the player's name", "text input", "remember a name between sessions", "empty input"],
    teaches: ["fn:dialogue_text"],
  },
  {
    file: "wings/identity.ink",
    shows: "player identity: _player_name and _player_pronouns, {slot.she} names and pronouns in story text",
    keywords: ["player name", "cover identity", "pronouns", "names in narration", "unmasking"],
    teaches: ["var:_player_name", "var:_player_pronouns", "tag:media_from"],
  },
  {
    file: "wings/hud.ink",
    shows:
      "HUD buttons: # hud_action (action knot or direct -> knot), -> DONE in an action knot, ~ hud_route() out of a loop, # hud_clear",
    keywords: ["hud button", "button that leaves a loop", "stuck in a loop", "action knot"],
    teaches: ["tag:hud_action", "fn:hud_route", "tag:hud_clear", "concept:hud-buttons"],
  },
  {
    file: "wings/timing.ink",
    shows:
      "timing: pacing_speed(), pacing_pause(), the four QTE functions, # timer (gate, styles, position, scope), the idle flavor loop",
    keywords: [
      "timer", "countdown", "QTE", "quick time event", "button mash", "pacing", "text speed",
      "timed pause", "escape clock", "idle loop",
    ],
    teaches: [
      "fn:pacing_speed", "fn:pacing_pause", "fn:qte_prompt", "fn:qte_sequence", "fn:qte_mash",
      "fn:qte_choice", "tag:timer", "tag:timer_duration", "tag:timer_fail", "tag:timer_style",
      "tag:timer_urgency", "tag:timer_warning", "tag:timer_position", "tag:timer_scope",
      "fn:timer_cancel", "tag:timer_stop",
    ],
  },
  {
    file: "wings/advanced.ink",
    shows: "Ink functions (~ return), tunnels (-> knot ->), and how a story names its model (VAR _llm_url)",
    keywords: ["ink function", "tunnel", "return a value", "which model a story uses"],
    teaches: [],
  },
  {
    file: "wings/gift_shop.ink",
    shows:
      "capstone: a RANDOM price, a scored haggle (# llm_scoring, # exchanges_aware), standing-based goodbyes",
    keywords: ["haggling", "scored conversation", "price", "several features together"],
    teaches: ["tag:llm_scoring", "tag:score_var", "tag:score_hints", "tag:exchanges_aware", "tag:stat"],
  },
];

/** The files of the showcase that demonstrate a catalog id, in table order. */
export function showcaseFilesFor(catalogId: string): string[] {
  return SHOWCASE_WINGS.filter((w) => w.teaches.includes(catalogId)).map((w) => `${SHOWCASE_DIR}/${w.file}`);
}
