<!-- keywords: start here, what is agentic ink, getting started, first story -->

# Start Here — Agentic Ink

Agentic Ink is Ink (the narrative scripting language) plus a tag-and-function
surface that drives AI characters: you write the structure and stage
directions; a local language model performs the dialogue live. Characters
have persistent memory, stats, outfits, and media — all controlled from the
`.ink` file.

**Writing your first story yourself?** Read the
[Director's Guide](DIRECTORS_GUIDE.md).

**If you are an AI assistant helping someone write a story, read
[AGENT_INSTRUCTIONS.md](AGENT_INSTRUCTIONS.md) next.** It defines the
navigation and checking workflow. Do not read whole example stories — they
are too large; use the index instead.

## How to find things

1. Open [index.md](index.md) (small; or `index.json` for machines). Match
   your task against the **Tasks** list first — recipes are complete,
   tested workflows.
2. For a single symbol, grep [index-symbols.md](index-symbols.md) for a
   keyword — or construct the path directly: tag `# foo:` →
   `reference/tags/foo.md`, function `bar()` → `reference/functions/bar.md`.
3. Open only the matched files. Every page is a few hundred words.

## The five non-negotiable rules

1. `$var$` expands inside prose tags; `{var}` expands in story text.
   Never `${var}`, never `{var}` inside a tag.
2. Tags are ONE line each. The pipe character works only inside `{ }`
   (sequences, conditionals); in tags, prose and choice text use an em dash.
3. Any beat that should speak once and stop needs `# max_exchanges: 0`,
   and a `...` pause line before a divert that follows it. After a
   conversation beat a `...` lets the player talk first, then Continue —
   don't put one before the scene's choices.
4. Scene = knot (`===`), beats = stitches (`=`). A knot with only tags before
   its first stitch needs an explicit `-> first_stitch`.
5. Use `+` choices for hubs and menus the player revisits; `*` choices vanish
   after one use.

## Starting a new story: structure first, dialogue second

Build the flow before the words. First write a version with one knot per
scene, `STUB:` placeholder lines saying what happens there, and
`[Go to: knot]` choices, with no generated dialogue at all. Play it in the
app and fix the flow until it's right. Then add the dialogue, one scene at
a time. Changing a branch in a structure pass takes seconds; changing it
after the dialogue is written means rewriting scenes. Writing both at once
is also where AI assistants get mixed up. The recipes show the three common
shapes: [linear](recipes/shape-linear.md),
[game with rounds](recipes/shape-rounds.md), and
[open chat](recipes/shape-open-chat.md).

Story folders starting with `_` (like `_showcase`) are samples that ship
with the app. The launcher shows them only when you pick **All**.
They are refreshed when the app is updated, so copy one to a new folder name
without the `_` before changing it.

## Structure of a story file

- `/* CHARACTERS: */` block declares the cast as **slots** — roles, not
  people; permanent characters live in their own TOML files and get cast
  into slots at launch
  ([slots vs. characters](reference/concepts/slots-vs-characters.md);
  [creating a character file](reference/characters/character-files.md)).
  Per slot, `cast: story` marks a character the story was written around
  (`cast: player`, the default, leaves the part to the player's pick),
  `secret: true` hides it behind a spoiler warning on the launcher, and
  `requires: outfit` / `staged_outfit` / `transitions` floats characters
  that can play the part to the top of the picker
  ([the CHARACTERS block](reference/blocks/characters.md)).
- Narration names whoever is cast with `{vendor}` or
  `{vendor.first_name}`, and uses `{vendor.she}`, `{vendor.her}`,
  `{vendor.him}` … for pronouns, so it reads right for any character
  ([names and pronouns](reference/concepts/names-and-pronouns.md)).
- `VAR _title = "..."` and `VAR _agentic_ink_schema = "2.0"` at the top.
- A long story can be split into several files: the main file lists them
  with `INCLUDE chapters/one.ink` lines above its first knot
  ([reference/concepts/multi-file-stories.md](reference/concepts/multi-file-stories.md)).
- Knots and stitches carry `#` tags that direct the AI performance
  ([reference/concepts/dialogue-scenes.md](reference/concepts/dialogue-scenes.md)).

## Checking your work

Run the checker after every edit — it catches unknown tags, bad values, and
structural traps before you ever play the story:

```
authoring-kit/check.sh stories/my_story/my_story.ink --strict
```

Run it from your user folder (`check.cmd` on Windows). The app writes both
scripts there; `agentic-story check` does the same if it is on your PATH.

Each finding names a rule; the matching file under `diagnostics/` explains
the fix. Iterate until exit code 0.
