// ============================================================================
// THE INK GALLERY - A Comprehensive Showcase of Every Working Ink Feature
// ============================================================================
//
// This story demonstrates ALL working features of the Agentic Story Ink system.
// It is designed to be:
//   1. PLAYABLE - A fun meta-story about exploring a museum of features
//   2. READABLE - Every line is commented so you can learn by reading the code
//   3. COMPREHENSIVE - Covers 80+ distinct Ink features
//
// THIS STORY IS SPLIT INTO SEVERAL FILES. This is the MAIN file: the cast, the
// metadata, every variable, the welcome, the hub menu and the ending. Each
// wing of the museum is its own file under wings/, pulled in by the INCLUDE
// lines further down (see "MULTI-FILE STORY" there). A knot in any file can
// be reached from any other file, exactly as if it were all one file.
//
// WING INDEX - which file shows what. Looking for one feature? Open only that file.
//   _showcase.ink                 the cast (CHARACTERS block), STYLES, metadata, every VAR and STORY_STAT, the welcome (# memory_recall), the hub menu, the ending (-> END, achievements)
//   wings/basics.ink              Ink basics: stitches, * and + choices, VAR / temp / CONST, RANDOM, arithmetic, conditionals, text sequences, LIST
//   wings/dialogue.ink            the Dialogue Wing menu, goal detection (# goal, # goal_choice), the rules-briefing shape with # timer_idle, LLM scoring (# llm_scoring), text styling markup
//   wings/conversation.ink        a # no_memory flashback with # media_effect, an # input: blocked menu, a conversation with # after_exchanges and wheel axes, conversation goals (# on_reply: decide + # option)
//   wings/monologue.ink           monologues: # type: monologue, # mark, # words, # gap, # max_interrupts, # on_interrupt, breakout buttons
//   wings/small_talk.ink          a character who keeps talking while the player decides: hidden rotating timers (# timer_visible: false) between stitches
//   wings/standing_direction.ink  secret per-character direction: _direction_<slot> VARs and the # direction_<slot> scene override
//   wings/memory.ink              salient memories: # input_var, # after_exchanges, # memory_event (read back by # memory_recall in this file's start knot)
//   wings/characters.ink          relationship stats: # stat (built-in and custom), standing() and stat() in conditionals, two speakers
//   wings/media.ink               images and video: # media, ~ media(), # media_from / # media_not / # media_transition, ~ media_video(), # media_loop, # media_persistent, ~ clear_media()
//   wings/outfits.ink             outfits: # outfit, # outfit_transition, # outfit_series, # outfit_menu and the <slot>_request_* VARs
//   wings/input.ink               typed input: dialogue_text(), the empty-input fallback, a persistent text STORY_STAT
//   wings/identity.ink            player identity: _player_name and _player_pronouns, {slot.she} names and pronouns in story text
//   wings/hud.ink                 HUD buttons: # hud_action (action knot or direct -> knot), -> DONE in an action knot, ~ hud_route() out of a loop, # hud_clear
//   wings/timing.ink              timing: pacing_speed(), pacing_pause(), the four QTE functions, # timer (gate, styles, position, scope), the idle flavor loop
//   wings/advanced.ink            Ink functions (~ return), tunnels (-> knot ->), and how a story names its model (VAR _llm_url)
//   wings/gift_shop.ink           capstone: a RANDOM price, a scored haggle (# llm_scoring, # exchanges_aware), standing-based goodbyes
//
// HOW TO USE THESE FILES:
//   Read this file top-to-bottom to learn how a story is set up, then open the
//   wing you care about. Or play the story and follow along.
//   Each section header explains what features it demonstrates.
// ============================================================================


// ============================================================================
// SECTION 0: PREAMBLE - Declarations and Setup
// Everything above the first knot (===) is the preamble.
// It runs once when the story loads.
// ============================================================================

/*
    MULTI-LINE COMMENT: This is an Ink multi-line comment.
    Everything between slash-star and star-slash is ignored by the compiler.
    We use these for large documentation blocks.
*/

/*
CHARACTERS:
  guide:
    description: A cheerful museum guide. Enthusiastic about Ink features. Speaks clearly and simply. Occasionally breaks the fourth wall.
    temperature: 0.5
    cast: story
    secret: true
  detective:
    description: A noir-style private investigator. Sharp, observant, dry wit.
    default: aria_vale_base
    tags: noir, investigator
    cast: story
    secret: true
  vendor:
    description: A street-smart shopkeeper running the gallery gift shop.
    default: sarah_baker_base
    tags: urban, merchant
    cast: story
    secret: true
  trainer:
    name: Workout Trainer
    description: A fitness coach demonstrating series outfits and outfit transitions.
    default: reyes_mendez_coach
    tags: outfits, demo
    cast: player
    requires: staged_outfit, transitions
*/
// The CHARACTERS block above defines the story's character SLOTS.
// Each slot becomes a variable (e.g. VAR detective = "detective") and can be
// referenced in # speaker: tags and helpers like standing(detective).
//
// Fields:
//   description: personality prompt used if no character file is bound to the slot
//   name:        display name of the character built from the description
//                (the slot name when absent)
//   default:     character ID (folder under characters/) bound on load
//   temperature: LLM creativity for inline (file-less) characters
//   tags:        free-form metadata (the launcher's picker ranks characters
//                sharing more of the slot's tags higher)
//
// Casting fields — these shape the launcher's cast screen, never the play:
//   cast:        story = "Recommended cast" (a character the story was written
//                around); player = "Your cast" (the player's pick). Absent = player.
//   secret:      true = the row hides behind a spoiler warning on the launcher.
//                (VAR _secret_cast = true would hide the whole cast instead.)
//   requires:    what a character needs to play the part — outfit,
//                staged_outfit (a 2+ stage series), transitions (transition
//                images). Characters that fit sort to the top of the picker;
//                the rest are badged "Missing: …" but can still be picked.
//   min_stages:  the fewest series stages the part needs (e.g. 3).
//
// Here the guide, detective, and vendor are the gallery's own staff: story
// cast, kept secret so the museum's residents are a surprise. The trainer is
// the one part left open to YOU — pick any of your characters; the picker
// floats the ones with a staged outfit and transitions to the top, since the
// Outfit Series and Outfit Transition exhibits are built around them.
//
// The "guide" slot has no default — it's a pure inline character defined here.
// The "detective" slot defaults to characters/aria_vale_base/, "vendor" to
// characters/sarah_baker_base/. The "trainer" default, reyes_mendez_coach, is
// NOT in the library: he is Coach Workout's own cast member. Until the player
// promotes him (right-click him in Coach Workout's cast → Add to My
// Characters), this slot plays a stand-in built from its description and
// named by its name: key ("Workout Trainer") — no images, no memories — and
// the outfit exhibits say how to bring him in. That takes a New Game: a save
// keeps the cast it was made with, so Continue would bring the stand-in back.
// The launcher's cast row shows that stand-in, not the missing character.

/*
STYLES:
  ghost:
    color: 88ccff
    italic: true
    float: true
*/
// The STYLES block declares CUSTOM text styles, applied inline with @ghost@…@@.
// The three built-in voices — !!yell!!, ((whisper)), [[key term]] — need no
// declaration. All of it is demonstrated in the Dialogue Wing's Text Styling
// Room. Full reference: authoring-kit/docs/reference/blocks/styles.md.

// ----------------------------------------------------------------------------
// METADATA VARIABLES - Story information displayed in the story browser.
// All start with underscore (_) to distinguish from game state variables.
// These are read by the app's story listing UI.
// ----------------------------------------------------------------------------
VAR _title = "The Ink Gallery"
VAR _agentic_ink_schema = "2.0"
VAR _description = "A comprehensive showcase of every working Ink feature. Explore a museum where the exhibits are the features themselves."
VAR _author = "AgenticStory Team"
VAR _version = "1.0"
VAR _tags = "showcase, reference, tutorial, all-features"
VAR _estimated_minutes = "15"
VAR _compatible_characters = "aria_vale_base, sarah_baker_base"
VAR _content_warnings = ""

// _direction: Global LLM direction that applies to ALL beats in this story.
// This shapes the tone and style of every LLM-generated line.
VAR _direction = "Tone: Friendly and educational. Characters are self-aware that they are in a showcase. Keep dialogue clear, concise, and occasionally meta-humorous. When demonstrating a feature, the character should naturally reference what is happening."

// _direction_<slot>: the PER-CHARACTER sibling of _direction (Agentic Ink
// 1.5). A standing brief for ONE character: assign it with plain Ink logic
// and it rides in that character's prompts — every scene, every save — until
// reassigned. Nobody else ever sees it, and story VARs are never broadcast
// into prompts, so it is the right home for secrets. Demonstrated in the
// Dialogue Wing's Standing Direction Room.
VAR _direction_detective = ""

// ----------------------------------------------------------------------------
// _llm_url — the chat model this story was written and tested against.
//
// >>> WRITE THE URL WITH NO "https://" <<<
// Ink treats "//" as the start of a comment EVERYWHERE, including inside a
// quoted string. So this line:
//     VAR _llm_url = "https://huggingface.co/unsloth/..."
// is read by the compiler as:
//     VAR _llm_url = "https:
// ...and the story fails with "Expected close quote for string expression".
// Give the bare host and path instead — the app re-attaches https:// itself.
//
// TWO WAYS TO WRITE IT — prefer the first:
//
//   A REPO (recommended):  {org}/{repo} on the host, e.g.
//       huggingface.co/unsloth/gemma-4-E4B-it-GGUF
//     You are naming the model FAMILY and letting the app choose the size.
//     It reads the repo, works out how much memory this particular machine
//     can give a model, and picks the largest quantization that will actually
//     run on it. The player with 8 GB and the player with 64 GB both get
//     something that works — from one line you wrote once.
//
//   A SINGLE FILE:  {org}/{repo}/resolve/{branch}/{file}.gguf
//     Pins one exact quantization for everybody. Use it only when a specific
//     build genuinely matters, because the size that suits your machine is
//     unlikely to suit theirs.
//
// _llm_sha256 belongs with the FILE form only — it is the fingerprint of one
// exact file, so it cannot describe a repo where the app is choosing. With it,
// the app recognises the author-tested file under any name and can say plainly
// when the player has a different build rather than quietly running on it.
// Get it from the "SHA256" line on the file's Hugging Face page.
//
// WHAT HAPPENS AT LAUNCH: the app looks for a suitable model locally; if none
// is there, the player is offered the download, or any model already on their
// drive. The repo's optional extras — a vision extension, a speedup model —
// are offered as tickboxes at the same time. If the player's own model is a
// different FAMILY than the one named here (Gemma vs Qwen, say), they're told
// so once per story and choose which to use. Authors never handle any of
// that — one URL is the whole job.
//
// LIMITS: one plain chat model, and only that. A vision projector
// (mmproj-*.gguf) is rejected as the story's model, a draft/MTP model cannot
// be requested directly, and there is no second URL and no "tier" variables.
// Quantization, memory fit and slot concurrency are the app's problem.
// ----------------------------------------------------------------------------
// Gemma 4 26B-A4B, a Mixture-of-Experts model, from the repo that publishes a
// full ladder of sizes (NOT the "-qat-" repo, which holds a single 14 GB file
// and so gives the app nothing to choose from). A graphics card too small to
// hold it whole still runs it: the app keeps the attention layers on the card
// and the expert layers in system memory, and marks that choice "Fits —
// slower". That needs about 24 GB of system memory beside an 8 GB card. On a
// machine that cannot run it at all, the launch dialog marks it too large and
// the player picks another model.
VAR _llm_url = "huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF"

// ----------------------------------------------------------------------------
// CONSTANTS - Values that never change. Declared with CONST.
// Unlike VAR, these cannot be modified at runtime.
// ----------------------------------------------------------------------------
CONST MAX_WINGS = 8
// Use constants for magic numbers that appear in multiple places.

// ----------------------------------------------------------------------------
// LISTS - Ink's enum/flag system. Items can be toggled on/off.
// Parentheses around an item means it starts as "selected" (active).
// Lists are powerful for tracking sets of things.
// ----------------------------------------------------------------------------
LIST badges = basics_badge, dialogue_badge, characters_badge, media_badge, input_badge, timing_badge, advanced_badge
// No items start selected (none in parentheses) - player earns them by visiting wings.

// ----------------------------------------------------------------------------
// GAME STATE VARIABLES - Track progress and player data.
// VAR declares a global variable with an initial value.
// Types: integers, strings, booleans (true/false).
//
// SESSION-ONLY: every VAR resets to its initial value each time the story
// loads. Use these for per-playthrough state. For counters that must SURVIVE
// across runs, use STORY_STAT instead (declared just below).
// ----------------------------------------------------------------------------

// ----------------------------------------------------------------------------
// STORY STATS — Persistent state that survives across sessions.
//
// times_played, times_died, times_completed are hardcoded names that persist
// to top-level fields of stats.yaml. tours_taken is a custom counter that
// lands under `counters` in the YAML.
//
// The three built-ins are APP-DRIVEN — read them, never increment them:
// times_played bumps on every session start, times_died on a # death:, and
// times_completed when the story reaches a clean END. Custom counters like
// tours_taken are yours, via STORY_STAT.increment / .add (see finale below).
// ----------------------------------------------------------------------------
STORY_STAT times_played = 0
STORY_STAT times_completed = 0
STORY_STAT tours_taken = 0
// A QUOTED default declares a persistent TEXT stat (Agentic Ink 1.4) — the
// string twin of the counters above. Write with ~ STORY_STAT.set("name", expr),
// clear with ~ STORY_STAT.set("name", "") — an empty string IS the cleared
// state. The Input Wing's Text Capture exhibit stores the visitor's name here,
// so the gallery still knows it in a future session.
STORY_STAT visitor_name = ""

// Progress tracking
VAR wings_visited = 0
VAR visited_basics = false
VAR visited_dialogue = false
VAR visited_memory = false
VAR visited_characters = false
VAR visited_media = false
VAR visited_input = false
VAR visited_timing = false
VAR visited_advanced = false
VAR visited_gift_shop = false

// Player data (captured during Input wing)
VAR player_name = ""

// ----------------------------------------------------------------------------
// PLAYER IDENTITY (reserved framework VARs — Identity Parlor, SECTION 7b)
//
// `_player_name` is NOT the same thing as the plain `player_name` above.
// The plain VAR is story-local: the framework never looks at it, and it only
// reaches a prompt where you write {player_name} / $player_name$ yourself.
// The underscore `_player_*` family is READ BY THE FRAMEWORK — it feeds the
// 👤 identity line that rides every dialogue generation. Full mechanics in
// the SECTION 7b header comment.
// ----------------------------------------------------------------------------
VAR _player_name = ""
// Empty = the Settings sheet's pronouns apply. The Identity Parlor's mirror
// placards set it for one line to show {player.she}-style keys.
VAR _player_pronouns = ""
// The alias the visitor wore before the unmasking — stashed so the reveal
// beat can still speak the OLD name after _player_name is cleared.
VAR showcase_alias = ""

// Scoring (used in Dialogue and Gift Shop wings)
VAR persuasion_score = 0
VAR pre_standing = 0
VAR haggle_score = 0

// Gift shop state
VAR souvenir_price = 0

// ----------------------------------------------------------------------------
// FRAMEWORK FUNCTIONS (auto-injected — do NOT declare these)
// These functions are implemented in the app runtime (TypeScript/Rust) and are
// provided to every story AUTOMATICALLY. You just call them — there is no
// EXTERNAL line to write. In fact these names are RESERVED: declaring one
// yourself (e.g. `EXTERNAL media(source)`) is a compile error
// ("You cannot declare 'media' as an external function..."). Rename your own
// function if it clashes.
//
// A GENERAL PRINCIPLE — most framework features have TWO front doors into ONE
// engine: a # tag: (the WRITER door — declarative, takes a literal value or
// $var$) and a ~ function() (the PROGRAMMER door — takes a COMPUTED argument
// and fires exactly where the line runs). # media: / ~ media(),
// # media_next / ~ media_next(), # metronome_bpm: / ~ metronome_set_bpm()
// all pair up this way. Neither door is "more powerful" — declare state with
// tags, perform actions with functions. The Media Wing demonstrates the pair.
// ----------------------------------------------------------------------------

// Player input:
//   ~ player_name = dialogue_text("What is your name?")
//     dialogue_text shows a text input field, returns the typed response.
//   Constrained picks are ordinary Ink choices — `+ [Option A]` / `* [Option B]`
//   — there is no separate menu function. Set a VAR inside the choice body if
//   you need to remember what was picked.

// Media:
//   ~ media("sunset.jpg")              exact filename
//   ~ media("person walking in rain")  semantic search query
//   ~ clear_media()                    clear the screen now (image/video/playlist)

// Timers (control countdown/countup timers started by timer tags):
//   ~ timer_cancel()   ~ timer_pause()   ~ timer_resume()   ~ timer_stop()

// Metronome (steady beat at a given BPM):
//   ~ metronome_set_bpm(120)   ~ metronome_stop()

// Pacing:
//   ~ pacing_pause(0.5)      hold the story N seconds (decimals allowed)
//   ~ pacing_speed("fast")   text reveal speed: "slow", "normal", "fast"

// Quick Time Events (QTE) — `fail` is a stitch name to divert to on failure
// (no leading "->"); `action` is "U"/"D"/"L"/"R"/"confirm":
//   ~ qte_prompt("U", 3, "qte_failed")          single timed button press
//   ~ qte_sequence("U, R, D, confirm", 5, "x")  buttons in order
//   ~ qte_mash("confirm", 5, 10, "x")           mash button N times in duration
//   ~ qte_choice("L: flee, R: fight", 4, "x")   timed directional choice

// ----------------------------------------------------------------------------
// FRAMEWORK RESULT VARIABLES (auto-injected — do NOT declare these)
// The runtime declares AND maintains all of these for every story. Just read
// them — {last_media_filename} in text, $last_media_filename$ in a beat.
// (A manual `VAR last_media_path = ""` is tolerated — the injector skips
// names you already declared — but it is needless boilerplate; this story
// declares none.)
//
//   Media:    last_media_path, last_media_filename, last_media_description,
//             last_media_confidence, last_media_was_generated,
//             last_media_candidates, last_media_reasoning, last_media_source,
//             last_media_score_source
//   Playlist: media_playlist_index, media_playlist_count
//   QTE:      qte_success, qte_result, qte_attempts_used, qte_presses
//   Scoring:  last_score_change, total_score
// ----------------------------------------------------------------------------

// ----------------------------------------------------------------------------
// SALIENT MEMORY DEMO STATE
// memory_note holds whatever the player types at the Memory Wing's desk (captured by
// # input_var:). It feeds a # memory_event: — an authored SALIENT MEMORY.
// Salient memories are the powerful memory tier that survives across sessions
// and never fades with recency like ordinary chat: authored memory events
// (# memory_event:), automatic session outcomes (did you finish? where did
// you stop?), and the LLM's END-of-story playthrough summary.
// ----------------------------------------------------------------------------
VAR memory_note = ""

// ----------------------------------------------------------------------------
// TIMED MONOLOGUE DEMO STATE
// Variables feed a monologue like any other tag: # mark: and # beat: expand
// $var$. monologue_topic is rolled at random on each visit (a different
// thing to comment on every time); showcase_visits copies the persistent
// STORY_STAT.times_played (how many times the player has opened this story)
// into a VAR so a mark can read it.
// ----------------------------------------------------------------------------
VAR monologue_topic = ""
VAR showcase_visits = 0

// ----------------------------------------------------------------------------
// CONVERSATION GOALS DEMO STATE (Dialogue Wing's Conversation Goals Room)
// The case file. Three pieces of STORY KNOWLEDGE the detective needs whoever
// is cast in the part — written here, not in a character file. None of it is
// in any prompt until the visitor asks: the goal's stitch answers from its
// piece, then adds that piece to case_notes, which rides the conversation
// beat so follow-up questions still have it.
// ----------------------------------------------------------------------------
VAR case_victim = "THE VICTIM: Otto Brandt, 61, has run the pawnshop for thirty years. He was hit once from behind and will recover. He says he saw nothing — but an hour before closing he took the watch out of the window himself, as if he expected someone to come for it."
VAR case_suspect = "THE SUSPECT: Lena Marsh, a regular. She pawned the watch a month ago and came in twice last week trying to buy it back at the old price. The beat cop saw her on Calder Street near closing time. One problem: she is left-handed and the blow came from the right."
VAR case_theory = "YOUR THEORY: it was not the obvious suspect, a regular named Lena Marsh who wanted the watch back. The watch was never for sale — Brandt was holding it for somebody, and that somebody came to collect without paying. You think Brandt knows exactly who hit him and is too frightened to say."
// What the detective has told the visitor so far in this talk (starts empty).
VAR case_notes = ""
// Which written scenes have played — each plays once per visit to the room.
VAR told_victim = false
VAR told_suspect = false
VAR told_theory = false
VAR case_scenes = 0

// ----------------------------------------------------------------------------
// HUD ROOM DEMO STATE (wings/hud.ink)
// The lap counter the Count a Lap button raises. The button's action knot
// runs in a sandbox, but a VAR it changes is kept. Reset on entering the room.
// ----------------------------------------------------------------------------
VAR hud_laps = 0

// Outfit Menu exhibit (wings/outfits.ink): what the trainer had on before
// trying on the player's pick, so "Never mind" can put it back.
VAR outfit_before_fitting = ""

// ----------------------------------------------------------------------------
// MULTI-FILE STORY - the wings live in their own files.
//
// Each line below pulls one more .ink file into the story. The rules:
//   - These lines go in the MAIN file only (this one), above its first knot.
//     A file that is pulled in cannot pull in another.
//   - The path is relative to this story's folder, with / between folders.
//     It must match the file's spelling exactly, including upper/lower case.
//   - The file must be inside this story's folder. Nothing outside is read.
//   - Above its first knot, a wing file may hold only VAR / CONST / LIST /
//     EXTERNAL / STORY_STAT lines and comments. This story keeps every
//     declaration here in the main file, so the wings hold knots only.
//   - The CHARACTERS and STYLES blocks and the metadata VARs stay here: the
//     launcher reads them from the main file.
// Everything is one story once loaded: the hub below diverts into knots that
// live in the wing files, and the wings divert back to the hub.
// Full reference: authoring-kit/docs/reference/concepts/multi-file-stories.md
// ----------------------------------------------------------------------------
INCLUDE wings/basics.ink
INCLUDE wings/dialogue.ink
INCLUDE wings/conversation.ink
INCLUDE wings/monologue.ink
INCLUDE wings/small_talk.ink
INCLUDE wings/standing_direction.ink
INCLUDE wings/memory.ink
INCLUDE wings/characters.ink
INCLUDE wings/media.ink
INCLUDE wings/outfits.ink
INCLUDE wings/input.ink
INCLUDE wings/identity.ink
INCLUDE wings/hud.ink
INCLUDE wings/timing.ink
INCLUDE wings/advanced.ink
INCLUDE wings/gift_shop.ink

// ----------------------------------------------------------------------------
// ENTRY POINT
// The story always needs an initial divert to start.
// -> means "go to this knot." It's like a goto, but structured.
// ----------------------------------------------------------------------------
-> start


// ============================================================================
// SECTION 1: START - Welcome Scene
// Features: # speaker, # beat, # max_exchanges: 0, # room, ..., ->,
//           # memory_scope, # memory_recall (salient memories)
// ============================================================================

=== start ===
// === knot_name === defines a "knot" - the main unit of Ink structure.
// Think of knots as scenes in a screenplay.

# room: guide
// # room: declares which character(s) are present in this scene.
// If only one character is in the room, # speaker: is optional.

# speaker: guide
// # speaker: tells the LLM which character is speaking.
// The character's personality (from their file or inline CHARACTERS block) shapes the output.

# max_exchanges: 0
// # max_exchanges: 0 means "generate ONE line of dialogue, then stop."
// This is the "speak once, show choices" pattern.
// 0 = no back-and-forth. The LLM speaks, then control returns to Ink.

# memory_scope: story
// # memory_scope: story limits memory recall in THIS SCENE to this story's
// own history. The Memory Desk note belongs to The Ink Gallery, so we don't
// want a memory from some other story surfacing in this greeting. Sticky —
// clears automatically on knot change, so the rest of the tour goes back to
// the default "open" scope (any story the character has lived).

# memory_recall: event
// # memory_recall: pulls a SALIENT memory into this beat with DIRECTOR
// AUTHORITY. This is THE technique for making a character act on a memory
// instead of merely knowing it:
//
//   # memory_recall: fetches and pins;  # beat: directs the performance.
//
// The engine injects recalled # memory_event: notes VERBATIM in a
// "📌 Director's recall" section right next to the scene direction — "the
// story has pulled this memory to the front of your mind for THIS line,
// address it directly". That is deliberately NOT the 🧠 background-memories
// pile (which is framed "background only, do not dump" and adds character
// without steering the line).
//
// Reserved values:
//   event   — the single latest authored # memory_event: note ONLY — the
//             last thing the character was told to keep. Deterministic: no
//             outcomes, no summaries, no semantic search, and never an
//             older note competing with the newest. Use this for note-box
//             patterns like the Memory Desk below.
//   outcome — how things ended last time (compacted into character voice).
//   random  — one random salient memory (surprise callbacks).
//   anything else — a semantic query over salient frames. CAUTION: free
//             queries can collide with the automatic bookkeeping. We first
//             shipped this exhibit as "the note the player left at the
//             memory desk" — which embeds almost identically to the
//             automatic outcome sentence "the player LEFT the story", so
//             old quit-records outranked the actual note. `event` fixed it.
//
// FIRST VISIT? No note exists — the engine tells the guide "you have no
// memory of this — do not invent one", so the beat below still plays
// cleanly. That fallback is what makes this tag safe at the top of a story.

// STORY_STAT.times_completed > 0 is a persistent check: true on any
// playthrough after the visitor has finished the tour at least once.
{ STORY_STAT.times_completed > 0:
    # beat: This visitor has completed The Ink Gallery $STORY_STAT.times_completed$ time(s) before. Welcome them back warmly as a returning regular. If the director's recall hands you a Memory Desk note, make it the CENTERPIECE of this welcome — quote it back word for word and be delighted the system worked. Only fall back to general warmth if there is no note.
- else:
    # beat: Welcome the visitor to The Ink Gallery, a museum dedicated to showcasing every feature of the Ink scripting language. Tell them you'll be their guide. If the director's recall hands you a Memory Desk note from an earlier visit, make it the centerpiece — quote it back word for word. Otherwise just welcome them fresh. Mention there are eight wings to explore, plus a gift shop — and that the Memory Wing is where they can leave you a note to quote back next visit. Be enthusiastic but not overwhelming.
}
// # beat: is the most important tag. It tells the LLM WHAT to say/do.
// Write beats in natural language, like directing an actor.
// The LLM generates dialogue that follows this direction.
// NOTE the recall/beat pairing: # memory_recall: put the note in the
// guide's hands with director authority; the beat says what to DO with it
// on screen ("make it the centerpiece — quote it back word for word").
// Without the beat leaning on it, even a pinned memory is just context.

...
// ... is the PAUSE MARKER. It creates a "tap to continue" moment.
// The player sees the generated text, taps/clicks, then the story advances.
// Without ..., the story would immediately continue to the next content.

// Lifetime stats — printed as prose using {var} substitution. STORY_STAT.x is
// rewritten by the preprocessor to a mirror VAR, which Ink then prints inline.
Times played: {STORY_STAT.times_played}. Times completed: {STORY_STAT.times_completed}.
...

-> hub
// -> diverts to another knot. This is how you move between scenes.
// After the guide's welcome, the tour opens at the hub. Leaving a note for
// next time is its own wing (the Memory Wing, SECTION 1b) — the welcome
// above is where that note comes back.


// ============================================================================
// SECTION 2: HUB - Central Museum Hub
// Features: + sticky choices, # input: blocked, {var} substitution,
//           conditional choices, comparisons
// ============================================================================

=== hub ===
// The hub is the main menu. Players return here after each wing.

# speaker: guide
# input: blocked
// # input: blocked disables the text input box.
// Players can ONLY pick from the choices below - no free typing.
// Other values: "open" (default), "wheel_only", "timed"

// ⚠️ AUTHOR'S NOTE — DO NOT add a "# beat:" to this knot.
// Hub is a STATIC menu by design. A beat and prose in one segment play in
// document order, one tap per piece — and a hub the player loops through
// would pay that extra tap AND a fresh generation on every visit.
// (authoring-kit/docs/reference/concepts/dialogue-scenes.md, "Beats and
// prose in one segment".)
//
// Rule of thumb for menu/hub scenes: choose ONE.
//   • LLM-driven greeting → use # beat: ... and NO inline {var} prose afterward.
//   • Static {var} demo  → keep the prose, drop # beat:.
//
// We picked static here because hub is a navigation menu the player revisits
// often; static is faster, predictable, and demonstrates {var} substitution
// cleanly. start (the welcome knot) already demonstrates # beat: with
// # max_exchanges: 0, so we don't lose that teaching moment.

// Display visit count using {var} substitution in regular Ink text:
You've explored {wings_visited} of {MAX_WINGS} wings.
// {wings_visited} prints the variable value inline.
// {MAX_WINGS} works with CONST values too.
// RULE: $var$ in tags, {var} in text. Never mix them up.

...
// Pause so the player can read the prose above before choices replace it.
// Without ..., the rendered choice menu immediately clobbers the line.

// + creates a STICKY CHOICE - it can be selected multiple times.
// * creates a SINGLE-USE CHOICE - it disappears after being picked.
// The hub uses + because players return here repeatedly.

+ [Basics Wing - Ink Fundamentals]
    -> wing_basics

+ [Dialogue Wing - Conversation Systems]
    -> wing_dialogue

+ [Memory Wing - Leave a Note for Next Time]
    -> wing_memory

+ [Characters Wing - Relationships]
    -> wing_characters

+ [Media Wing - Images and Video]
    -> wing_media

+ [Input Wing - Player Text Capture]
    -> wing_input

+ [Identity Parlor - Names and Masks]
    -> identity_parlor

// Like the Identity Parlor, the HUD Room is open from the hub but is not one
// of the eight counted wings: no badge, no wings_visited.
+ [HUD Room - Buttons That Stay or Leave]
    -> hud_room

+ [Timing Wing - Pacing and QTEs]
    -> wing_timing

+ [Advanced Wing - Functions and Tunnels]
    -> wing_advanced

// CONDITIONAL CHOICE - Only appears when a condition is true.
// The gift shop unlocks after visiting at least 3 wings.
+ {wings_visited >= 3} [Gift Shop - {vendor}'s Souvenirs]
    -> gift_shop

// Always available. Forces an end-game path so the player can finish the tour
// and have a completion recorded (the app bumps STORY_STAT.times_completed
// automatically at a clean END).
+ [End Game Room - How Stories End]
    -> end_game


// ============================================================================
// SECTION 11: END GAME ROOM - How Stories End (and Completion Tracking)
// Features: -> END, STORY_STAT.times_completed persistent counter,
//           $STORY_STAT.x$ in beats, {STORY_STAT.x} in prose
//
// Always reachable from the hub. Forces an end-game path so the player can
// finish naturally and record a completion.
// ============================================================================

=== end_game ===
// scene: "End Game Room - How Stories End"

# speaker: guide
# max_exchanges: 0
// Never write a literal arrow divert in a beat or prose line — Ink can
// tokenize it as a real divert and jump the story, and it leaks raw syntax
// into the character's dialogue. Describe endings in words instead.
// $STORY_STAT.times_completed$ expands inside the beat tag.
# beat: Welcome them to the End Game Room. Explain that every Ink story needs a deliberate ending, and that finishing The Ink Gallery is recorded as a "completion" that persists across sessions. Make it clear, in your own words, that ending now WILL mark a completion. Mention they've completed the tour $STORY_STAT.times_completed$ time(s) so far. Be warm and a little ceremonial.
...
// Pause split so the {var} prose doesn't clobber the beat above.

Completions recorded so far: {STORY_STAT.times_completed}.
...

* [End the story now — mark this as a completion]
    # speaker: guide
    # max_exchanges: 0
    # beat: Confirm warmly that you're ending the tour and marking this run as a completion — their lifetime count ticks up by one. Send them off to see their results.
    ...
    -> finale

+ [Not yet — keep exploring]
    -> hub


// ============================================================================
// SECTION 12: FINALE - Completion and Summary
// Features: Conditional text per wing visited, inline conditionals, -> END
// ============================================================================

=== finale ===
// scene: "Museum Exit"

# speaker: guide
# max_exchanges: 0
# beat: The visitor is leaving the museum. Thank them for coming. Mention how many wings they visited ($wings_visited$ out of 8). If they visited all 8, congratulate them on a complete tour. If not, encourage them to come back for the rest. Wish them well.

...
// Pause split. Let the guide's farewell
// finish before the conditional-prose stats summary streams in.

// CONDITIONAL TEXT - Show what was visited:
Your visit summary:
{ visited_basics: - Basics Wing: Explored }
{ visited_dialogue: - Dialogue Wing: Explored }
{ visited_memory: - Memory Wing: Explored }
{ visited_characters: - Characters Wing: Explored }
{ visited_media: - Media Wing: Explored }
{ visited_input: - Input Wing: Explored }
{ visited_timing: - Timing Wing: Explored }
{ visited_advanced: - Advanced Wing: Explored }
{ visited_gift_shop: - Gift Shop: Visited }

// INLINE CONDITIONAL in text:
You collected {wings_visited} of {MAX_WINGS} badges.

{ player_name != "":
    // Only show if they visited the Input Wing and provided a name:
    Thank you for visiting, {player_name}.
- else:
    Thank you for visiting, mysterious stranger.
}

{ wings_visited >= MAX_WINGS:
    You've seen everything The Ink Gallery has to offer. You are now an Ink expert!
- else:
    { wings_visited >= 4:
        You saw most of the museum. Come back to explore the rest!
    - else:
        You only scratched the surface. There's much more to discover!
    }
}

// === STORY_STAT updates (Phase A persistence) ===
// These changes persist to stats.yaml. Quitting and reopening shows them.
// NOTE: times_completed is NOT incremented here — the built-in counters are
// app-driven, and the app records the completion itself when this run
// reaches its clean END below. The custom tour counter is ours to bump.
~ STORY_STAT.add("tours_taken", 1)

// Lifetime totals. times_completed still shows the PRE-completion value
// here — the app's bump lands at the END settle, a moment from now.
Times played: {STORY_STAT.times_played}. Completions recorded before this one: {STORY_STAT.times_completed}. Tours taken, counting this one: {STORY_STAT.tours_taken}.

// First-completion achievement. STORY_STAT.unlock returns silently if the
// achievement is already present, so the message and the unlock both gate
// on the author-owned counter (readable immediately, unlike the built-in).
{ STORY_STAT.tours_taken == 1:
    ~ STORY_STAT.unlock("first_tour_complete")
    Achievement unlocked: First Tour Complete!
}

// Loyalty achievement on the third completion. Guarded with STORY_STAT.has
// so the prose only prints the first time the threshold is crossed.
{ STORY_STAT.tours_taken >= 3 and not STORY_STAT.has("museum_regular"):
    ~ STORY_STAT.unlock("museum_regular")
    Achievement unlocked: Museum Regular!
}
...

-> END
// -> END terminates the story. No more content will be generated.
// This is the final divert in any story.
//
// -> END vs -> DONE: in an ordinary knot like this one, the app treats them
// the same (the story ends, The End shows, a completion is recorded). Write
// -> END for an ending so it reads as one. -> DONE belongs at the end of a
// HUD button's action knot, where it means "this action is finished" and the
// player stays put; there, -> END does NOT end the story. See wings/hud.ink.
