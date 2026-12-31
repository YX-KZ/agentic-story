# Writing Stories: Ink + Agentic Story Extensions

Agentic Story uses **[Ink](https://github.com/inkle/ink)**, Inkle's open-source scripting
language for interactive narrative. If you know Ink, you already know most of what you need.

## Write with a coding agent

There is no visual editor for Agentic Ink: a story is a plain-text `.ink` file. You can get
very far with just a coding agent (Claude Code, Codex, Cline, …), including one that runs a
local model. The authoring kit has enough documentation for any of them:

- **The rules file.** An installed copy of the app puts the kit's agent instructions in
  your AgenticStory folder as `AGENTS.md`, `.clinerules` and `.roorules`. Open that folder
  in your agent and it picks them up. The same file is
  [authoring-kit/docs/AGENT_INSTRUCTIONS.md](../authoring-kit/docs/AGENT_INSTRUCTIONS.md):
  point your agent at it, or paste it into the agent's rules.
- **The index.** [authoring-kit/docs/](../authoring-kit/docs/START_HERE.md) is built for
  lookups, so the agent reads only the pages a task needs.
- **The checker.** The agent writes, runs the story checker that ships with the app
  (`pnpm ink:check` in this repository), fixes what it reports and runs it again.

Describe the story in your own words (who is in each scene, what the player can do, how
it ends) and let the agent turn that into knots, beats and choices.

## Learning Ink

This document does **not** teach Ink. To learn the language — knots, stitches, choices,
diverts, variables, weave, sequences, conditionals — use inkle's official guide:

- **[The Ink writing tutorial](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md)**
  — the canonical, end-to-end guide.

Standard Ink works here. One part is stricter than stock Ink: **`INCLUDE`**. A story may be
split into several `.ink` files, but the `INCLUDE` lines go in the story's main file only,
each names a file inside the story's own folder, and an included file holds only declarations
above its first knot (see [Splitting a story into several files](#splitting-a-story-into-several-files-include)).
What follows is only the **thin layer we add on top** so that Ink can drive an AI-generated,
media-rich experience.

> **The fastest way to learn our extensions** is to read the bundled
> [`_showcase`](../stories/_showcase/_showcase.ink) story. Every feature below appears there,
> and every line is commented. It is split into one file per wing of its museum
> ([`wings/`](../stories/_showcase/wings/)); the top of the main file lists which file shows
> which feature, so you can open just the one you need. Or play it and follow along in
> the source.

This document is the guided overview. The **complete, generated API reference** — every
tag, its lifecycle and value grammar, the framework functions and variables, and the
reserved names — is **[INK_REFERENCE.md](INK_REFERENCE.md)**.

---

## What we add to Ink

Our extensions come in three forms, in increasing order of how "non-standard" they are:

1. **Tags with meaning** — we attach behavior to `# tag:` lines. This is 100% valid Ink;
   tags are a native Ink feature. We just interpret specific ones.
2. **`$var$` expansion inside tags** — a small convenience on top of tag text.
3. **Genuine syntax additions** — `STORY_STAT` and the `CHARACTERS:` block. These are
   processed by our preprocessor before the story reaches the Ink compiler.

### Version your story

Agentic Ink is a custom dialect of Ink. The current version is **Agentic Ink 2.0**.
Stories declare the version they were written for:

```ink
VAR _agentic_ink_schema = "2.0"
VAR _version = "1.0.0"
```

`_agentic_ink_schema` means "interpret this story using Agentic Ink 2.0 behavior."
`_version` is only your story's own release number. A story with no declaration is
treated as the newest schema the app supports.

The app will use schema versions as the compatibility line:

- If a story is **newer than this app supports**, the app refuses to run it and asks the player
  to update the app. (This is the one hard compatibility block — everything else, including
  unknown tags, warns and still plays.)
- If a story uses a feature added in a later 2.x release, the reference says which schema
  number to declare.

Schema numbers follow normal compatibility intent:

- **Minor versions** (`2.0` to `2.1`) only add capabilities. A 2.0 story plays unchanged in
  every 2.x release.
- **Major versions** (`2.x` to `3.0`) are the only place behavior may change, and we aim to
  keep older stories playable even then.

[API stability](API_STABILITY.md) has the full promise, for stories and character files.

Model metadata is intentionally simple: a story may recommend the model it was tested with.
Players can override the model, but then model-specific behavior is their responsibility.

### 1. Tags drive AI behavior

In standard Ink, a tag is just metadata. In Agentic Story, certain tags tell the engine to
generate dialogue, pick media, track relationships, and more. The most important ones:

| Tag | Purpose |
|-----|---------|
| `# speaker: <character>` | Who is speaking the next AI-generated line. |
| `# beat: <direction>` | A natural-language stage direction. The LLM writes the actual dialogue from it. |
| `# type: conversation` / `# max_exchanges: N` | Run a back-and-forth instead of a single line (unset = 3 replies; `0` = speak once). The player sees how many replies are left. A `...` after a conversation beat lets them talk first, then **Continue** — it never cancels the conversation. Add `# exchanges_aware: true` when the character should know how many tries are left. |
| `# type: monologue` + `# mark:` lines | One character holds the floor and delivers a speech that hits your outline, one statement at a time (see *planned monologues* below). |
| `# media: <description>` | Ask the engine to find/show matching media. |
| `# media_per_line: true` | Every line a character speaks in the knot re-picks the image to match their reaction (the reply's expression and private thought, matched against the image captions — no extra LLM call). Pair it with `# media:` to pin the framing ("waist-up, looking at the camera"); `# media_count: N` sizes that search's pool (30 by default here, 7 otherwise). |
| `# hud_cooldown: <id>, <seconds>, <message>` | Lock a HUD button for N seconds after each press, so a chance action can't be spammed. The button recharges as a visible sweep; a press while it is locked says "available in X.X seconds" — or your own message (the message is optional; write `[time]` where the seconds left should appear). The lock pauses with the game and survives save and load. |
| `# room: <char1>, <char2>` | Who is present in the scene (applies to a whole knot). |
| `# input: <mode>` | Choose how the player responds (`blocked` or `open` free text). |
| `# stat: <slot>, <stat>, <delta>` | Change a character stat. Slot comes **first**, then the stat name, then the delta. `<stat>` can be a built-in (`affinity`/`trust`/`respect`/`fear`) or any custom name you invent (e.g. `drunkenness`). Read it back with `stat(slot, "name")`. |
| `# no_memory: true` | Mark dialogue as performative (flashbacks, cutscenes) so it isn't remembered. |
| `# memory_event: <prose>` | Declare a salient memory at the moment it happens ("The player defeated the warden.") — remembered by everyone in the room, across stories. Put it on victories, endings, climaxes. |
| `# memory_recall: <what>` | Have the character pull up a big memory this beat: `event` (their `# memory_event:` notes, quoted word for word), `outcome` (how things ended last time), `random`, or a free query. The tag fetches and pins the memory with director authority; write the `# beat:` to lean on it ("quote the note back"). |
| `# input_var: <var>` | The player's next typed input is also captured, verbatim, into this Ink VAR — branch on it or feed it into `$var$` tags (see the showcase's Memory Desk). |

> **Write beats as plain English, not code.** A beat is a direction to an actor:
> `# beat: Greet the player warmly and ask what brings them here.` Never call functions like
> `RECALL()` — the engine infers what the character needs to know from the beat.

This is not an exhaustive list — the showcase demonstrates the full set, including scoring
(`# llm_scoring:`, `# score_hints:`, `# score_var:`), affinity scoring
(`# affinity_target:`), media control (`# media_from:`, `# media_not:`,
`# media_persistent:`, `# media_transition:`), and outfits (`# outfit:`,
`# outfit_series:`, plus `# outfit_transition` — a knot-level tag that plays a
character's between-states transition imagery when they have it and cleanly skips the whole
knot when they don't; see `INK_REFERENCE.md` and the showcase's Outfit Transitions exhibit).

**The outfit menu.** `# outfit_menu: <title>` (with optional
`# outfit_menu_for: <slot>`) opens a modal selection list of the character's outfits —
label, description, and a square thumbnail per row, driven by controller, touch, keyboard,
or mouse — and parks the story until the player picks. Nothing is auto-applied: the pick
lands in the `<slot>_request_*` VARs (including `<slot>_request_desc`), your next
knot confirms it in dialogue, and `# outfit: $<slot>_request_outfit$` commits it (an exact
outfit id skips the selector LLM entirely). The menu is a mandatory pick — author the
decline path as a choice on your confirmation knot. See the showcase's Outfit Menu exhibit.

**Checkpoints and death.** `# checkpoint: <label>` silently
writes (or overwrites) a per-story checkpoint save slot when the player reaches it — no
prompt, no toast. Checkpoints double as chapter select: they appear in the launcher's
Continue dialog and the in-game Save/Load dialog, each labeled with the characters that
reached it, and any run reaching a checkpoint overwrites that slot (labels are the slot
identity — keep them unique per story, and note they are *not* `$var$`-expanded).
`# death: <message>` (with optional `# death_hint: <hint>`) is the failure-state
primitive: the death knot plays its prose, then — at its `-> END` — a Game Over screen
shows the message and hint with **Continue from the last checkpoint** (when one exists),
**Restart**, and **Quit**. A death permanently increments the built-in `times_died`
STORY_STAT (story-wide and per-character) and never counts as a completion. Put a
checkpoint in the knot *before* the danger, never in the death knot itself.

**Planned monologues.** A `# type: monologue` knot is a speech you
outline and the engine performs. Write one `# mark:` per point in order; a double-quoted
mark (`# mark: "I blame you."`) is printed exactly as written while the LLM writes into and
out of it, and a trailing `[statements: N, words: N, hold: N]` tunes one mark.
`# max_statements:` sets the total (one per mark when omitted), `# words:` the soft length
of each statement. Pacing: without `# gap:` each statement waits for a tap; `# gap: 3`
auto-plays the speech (the next line plays once 3 s have passed *and* it has been
generated), `# gap: 3 locked` stops a tap from shortening the wait, and `[hold: N]` is a
dramatic pause before one mark. Interruptions are opt-in: `# max_interrupts: N` shows the
Interject box, and `# on_interrupt:` says what an interjection does — `decide` (classify it
against the knot's `# option:` lines and take the winner's divert; anything unclassifiable
is acknowledged and the speech resumes), `-> knot`, a quoted reply, or a direction for a
short in-character answer. `# goal:` + `# on_goal: -> knot` turns a password or a
confession into an exit. Everything is knot-scoped: declare `# type: monologue` in each
monologue knot. Recipe: *Write a monologue that hits your points*; full example:
`stories/interrogation_demo/`.

**Conversation goals.** `# on_reply: decide` on a conversation beat turns an open chat
into a directed scene. List what the story is listening for as `# option:` lines (the
`# decide:` grammar: `label, what the player does -> stitch`). Every line the player sends
is checked against them before the character answers. A goal that is met plays its stitch
as the answer (a picture, a `# stat:`, a reveal); when that stitch diverts back to the
conversation's own stitch, the conversation resumes in the same text box with the same
reply count, so the player feels one continuous talk. A goal whose target is another knot
ends the conversation. A line that meets no goal gets an ordinary reply. Keep each goal's
stitch in the conversation's knot, write no `...` in it, and guard once-only reactions
with the stitch's own visit count (`{ praised > 1: -> chat }`). Recipe:
[Run an open conversation that listens for goals](../authoring-kit/docs/recipes/conversation-goals.md);
full examples: `small_talk` in `stories/_sarah_street_corner/` and the Conversation Goals
Room (`conversation_goals_room`) in `stories/_showcase/`.

**Supported media formats:** images `png`, `jpg`, `jpeg`, `webp`, `gif`, `bmp`, `tiff`;
video `mp4`, `webm`, `mov`; audio (`# sfx:`) `mp3`, `wav`, `ogg`, `m4a`, `flac`. **SVG is
not supported** and never matches. A `# media:` value that isn't a supported filename is
treated as a semantic description and searched, not loaded as a file.

### 2. `$var$` expansion inside tags

Standard Ink's `{variable}` substitution works in regular prose. **Inside tags, use
`$var$` instead** — `{...}` does not expand in a tag and `${...}` will break parsing.

```ink
VAR outfit = "casual"

# media: trainer $outfit$ gym      // ✅ expands to "trainer casual gym"
# beat: The price is $price$ gold. // ✅
You owe {price} gold.              // ✅ {var} in normal prose
```

`$var$` only expands in a fixed allowlist of prose-style tags (`# beat:`, `# media:`,
`# media_not:`, `# media_from:`, `# sfx:`, `# goal:`, `# score_label:`, and the
outfit tags — the full list is marked in [INK_REFERENCE.md](INK_REFERENCE.md)).
Structural tags treat their values as literal tokens.

### 3. Genuine syntax additions

**`STORY_STAT` — persistent counters and text.** For state that must survive across
playthroughs (times completed, achievements, lifetime counters, and strings the story
asked the player for), declare it at the top of the file and
access it with dotted syntax. The declared default picks the kind: a number makes a
counter, a quoted string makes a persistent text value:

```ink
STORY_STAT times_completed = 0
STORY_STAT greatest_fear = ""      // quoted default = persistent text

{ STORY_STAT.times_completed > 0: Welcome back! }

~ STORY_STAT.increment("times_completed")
Times completed: {STORY_STAT.times_completed}.

~ STORY_STAT.set("greatest_fear", fear)   // store a captured string
You fear {STORY_STAT.greatest_fear}.       // …and read it back any session
~ STORY_STAT.set("greatest_fear", "")     // clearing = set to empty
```

Ordinary `VAR`s reset every session; `STORY_STAT`s persist.

**Names and pronouns — `{slot.first_name}`, `{slot.she}`.** Any character can be
cast into any slot, so narration never hardcodes a name or a "she". Write the
slot, a dot, and the word you picture; the reader sees the cast character's own
word in the same grammatical role:

```ink
{vendor.first_name} slides the cash back. {vendor.She} won't look at you.
You hand {vendor.him} the money. {vendor.Her} hands shake.   // her/his = "her coat"
The last dollar is {vendor.hers}.                            // "it's hers/his/theirs"
{player.They} could leave now.                               // the player's pronouns
```

Any form of any supported pronoun set is a key (`she`, `he`, `they`, `him`,
`their`, `hers`, `herself`, `xe`, `xem` …); capitalize it at a sentence start. The
words come from the character file's `first_name`, `last_name` and `pronouns`.
Keys swap pronouns, never verbs, so put the name (not a pronoun key) before a
present-tense verb. In tags, write `$vendor.she$`. Full guide:
[names and pronouns](../authoring-kit/docs/reference/concepts/names-and-pronouns.md).

### The persistence contract

What survives between play sessions is a **frozen guarantee**, not an implementation detail:

| State | Lifetime |
|-------|----------|
| Ordinary `VAR`s | **Session-scoped.** Every new playthrough starts them fresh. Loading a save restores the values from when it was made. Never rely on a VAR outliving the playthrough. |
| `STORY_STAT`s | **Permanent and rollback-immune** — numeric and text values alike. They record what *really happened* across all playthroughs (completions, lifetime counters, stored strings). Loading a save re-reads the current record rather than the save-time values. |
| Character stats (`# stat:`) and character memory | Persist across sessions (they live with the character, not the story). |
| Session outcomes & END summaries | **Automatic.** Every session records how it ended (completed vs. left partway, and where); reaching END also writes an LLM performance summary. Characters bring these up when the player returns — even in a different story. Opt down with `VAR _memory_outcome = "story_only" / "character_only" / "off"` (declared up top; read once at load). |

Nothing else persists. (`PERSIST VAR` is not supported and never will be — the keyword is
reserved so it is always a clear compile error, not a silent no-op. For state that must
outlive the session, use a character stat, a `STORY_STAT` (numbers or quoted text), or a
story-owned character.)

**The `CHARACTERS:` block** — declare which characters a story expects, inside a multi-line
comment so it stays valid Ink:

```ink
/*
CHARACTERS:
  guide:
    description: A cheerful museum guide. Breaks the fourth wall.
    temperature: 0.5
  vendor:
    description: A street-smart shopkeeper.
    default: sarah_baker_base
*/
```

`default:` suggests a character to fill the role, but the player can swap in any character.

Four optional keys per role shape the cast screen the player sees before starting:

```ink
/*
CHARACTERS:
  villain:
    description: The warden who runs the block.
    default: briggs
    cast: story
    secret: true
  cellmate:
    description: Anyone at all.
    requires: staged_outfit
*/
```

- `cast: story` lists the role under **Recommended cast**, a character the story was
  written around. `cast: player` (the default) lists it under **Your cast**, for the
  player's own characters.
- `secret: true` hides the role behind a spoiler warning. `VAR _secret_cast = true` hides
  the whole cast.
- `requires: outfit`, `staged_outfit`, or `transitions` (plus `min_stages: N`) puts the
  player's characters that can play the part at the top of the picker. The others are
  marked, but can still be picked.

None of these lock a role: a player who looks behind the spoiler warning can still recast
it. Write `{villain}` in your text, not the default character's name.

---

## Grammar rules (they never change)

Every tag value follows the same small set of rules, checked by a built-in lint that
**warns but never blocks playback**:

- **Time is seconds, decimals allowed — in tags and functions alike.** `# timer_duration: 20`
  is twenty seconds, `~ pacing_pause(1.5)` a second and a half — or use a named preset where
  the tag takes one (`very_short`, `short`, `medium`, `long`, `very_long`, `marathon`). Unit
  suffixes (`10s`, `500ms`) are illegal in tag values. The one exception is the sub-second
  screen flourishes `screen_shake(intensity, duration_ms)` / `screen_flash(color, duration_ms)`,
  which take milliseconds, as the argument name says.
- **Booleans** are `true` / `false`, and a bare tag means `true` (`# no_memory` ≡
  `# no_memory: true`). A few tags use enums instead — spell them exactly:
  `# interjections: on|off`, `# input: blocked|open`.
- **Comma lists** (`# room:`, `# media_not:`): plain comma-separated tokens. Tokens are
  trimmed and empty tokens are dropped. No JSON arrays, no quotes.
- **One value per tag.** Options ride companion tags — e.g. `# media_transition: fade`
  next to `# media:` — never `key=value` pairs inside a tag.
- **Functions are positional and fixed-arity, forever.** Ink has no keyword arguments, so
  no Agentic Story function will ever grow them.
- **Tag keys are case-insensitive**; snake_case is canonical.
- **Stat deltas**: `# stat: slot, name, <delta>` where delta is `+`/`-`/`=` followed by a
  number, dice (`2d6`), or `ran(min,max)`.
- **Timers are knot-scoped by default.** Leaving the knot that created a timer silently
  retires it — no fail divert fires, no cleanup tag needed. A timer that must keep running
  across scenes (an escape clock, a bomb) opts out with the sticky `# timer_scope: story`
  tag where it is created; `# timer_scope: stitch` narrows the lifetime further.

### Two doors: tag or function

A handful of actions exist both as a tag (the writer door) and a function (the programmer
door). They are the same engine — the function form exists only for computed arguments or
imperative timing:

| Writer door (tag) | Programmer door (function) |
|-------------------|----------------------------|
| `# media: <description>` | `~ media(expr)` |
| `# media_next` / `# media_prev` | `~ media_next()` / `~ media_prev()` |
| `# stat: slot, name, +5` (applies a delta) | `~ stat(slot, name)` (reads the current value) |
| `# timer_stop` | `~ timer_stop()` |
| `# metronome_stop` | `~ metronome_stop()` |

---

## Names you can and can't use

These rules are part of the frozen API, so nothing a later release adds can collide with
your story:

- **Your functions, knots and stitches can't reuse a framework function's name** (`media`,
  `timer_stop`, `standing`, … or a reserved one from the appendix in
  [INK_REFERENCE.md](INK_REFERENCE.md)). Ink would treat your function as the built-in's
  fallback and the built-in would silently win, so this is a load error. Functions named
  `game_…` are an error too.
- **A function added in a later version never replaces yours.** If your story already has
  a function, knot or stitch with that name, yours is used, the built-in stays out of that
  story, and the app says so when the story loads.
- **Avoid the framework function families** for your own functions: `media_`, `timer_`,
  `metronome_`, `pacing_`, `qte_`, `screen_`, `audio_`, `hud_`, `dialogue_`, `input_`.
  Future built-ins are only ever added under these prefixes, so a function of yours there
  warns. Use your own prefix (`my_fade`, `fx_flash`).
- **A `VAR` starting with `_` belongs to the framework.** The underscore names that are
  yours to declare are the story metadata (`_title`, `_description`, `_author`, `_version`,
  `_agentic_ink_schema`, `_tags`, `_estimated_minutes`, `_compatible_characters`,
  `_content_warnings`, `_direction`, `_secret_cast`, `_llm_url`, `_llm_sha256`,
  `_memory_scope`, `_memory_outcome`), the `_player_*` identity variables, and
  `_direction_<slot>`. Any other `_` VAR warns — drop the underscore.
- **`<slot>_<name>` VARs are yours**, apart from the ones the framework already declares
  for each character slot (`<slot>_name`, `<slot>_outfit…`, `<slot>_request_…`) and the
  opt-in `<slot>_standing`, `<slot>_willing`, `<slot>_familiar`, `<slot>_memory_count`. The
  framework will never add another `<slot>_…` variable.
- **Tags starting with `x_` are yours.** `# x_todo: tighten this beat` never warns, does
  nothing at runtime, and will never become a framework tag — use it for notes and for
  your own tools. Every other tag name belongs to the framework: one it doesn't know
  warns and is ignored, and a later version may give it a meaning.
- **A block comment headed by a name in capitals belongs to the framework.** That is the
  shape of `/* CHARACTERS: */`, `/* STYLES: */`, `/* THEMES: */` and `/* WHEELS: */`: the
  name alone on the first line, in capitals, with a colon. Any other name of that shape
  warns. For a note of your own, write the header in lower case or use `//` lines.
  `TODO:`, `FIXME:`, `NOTE:` and `NOTES:` are always yours.

---

## One rule that bites everyone: `|` only inside `{ }`

The pipe character `|` is Ink syntax **inside curly braces**: it separates the options of a
sequence, cycle or shuffle (`{a|b|c}`, `{~calm|tense}`) and the two branches of a
conditional (`{met_her: Welcome back.|Hello.}`). Use it there freely.

**Outside braces** (in prose, tags and choice text) a bare `|` is a compile error. Use an
em dash (`—`) as a separator, or write `\|` when you need a literal pipe. Tags are one
line, so there is no YAML-style `# beat: |` block either. (This is plain Ink behavior, but
it surprises people coming from YAML or shell.)

---

## Splitting a story into several files (`INCLUDE`)

A long story can be split into several `.ink` files. The story's main file (the one named
after its folder) lists the others, and they load as one story: every knot, function and
variable is visible from every file.

```ink
// stories/night_shift/night_shift.ink — the main file
VAR _title = "Night Shift"
VAR _agentic_ink_schema = "2.0"

INCLUDE chapters/arrival.ink
INCLUDE chapters/the_vault.ink
INCLUDE helpers.ink

-> arrival
```

The rules are stricter than stock Ink's, on purpose: a downloaded story is not allowed to
choose which files on your computer get read.

- `INCLUDE` lines go in the **main file only**, above its first knot. An included file
  can't include another.
- The path is **relative to the story folder**, with `/` between folders. Names use
  letters, digits, `_`, `-` and `.`, and end in lowercase `.ink`. No `..`, no absolute
  paths, no quotes, no spaces.
- The spelling must match the file exactly, including upper/lower case, on every OS.
- The file must really be inside the story folder. A symbolic link is refused.
- Above its first knot an included file holds only `VAR`, `CONST`, `LIST`, `EXTERNAL` and
  `STORY_STAT` lines. The `CHARACTERS` block and the story metadata (`_title`,
  `_agentic_ink_schema`, …) stay in the main file.

Check the main file; the included files are checked with it, and a finding names the file
it is in. The bundled [`_showcase`](../stories/_showcase/_showcase.ink) is split this way.
Full reference:
[authoring-kit/docs/reference/concepts/multi-file-stories.md](../authoring-kit/docs/reference/concepts/multi-file-stories.md).

---

## Quick recap

- **Learn the language** from the [official Ink docs](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md).
- **Learn our layer** from [`_showcase`](../stories/_showcase/_showcase.ink).
- Our additions: meaningful tags, `$var$`-in-tags, `STORY_STAT`, and the `CHARACTERS:` block.
- `|` belongs inside `{ }` only. Elsewhere use `—` or `\|`.
- `INCLUDE` splits a story into files: main file only, paths inside the story folder.

Found something that behaves differently from stock Ink and isn't documented here? That's a
gap worth reporting — please open an issue.
