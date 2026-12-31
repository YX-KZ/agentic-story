<!-- keywords: agent instructions, llm workflow, how to write ink with an assistant, system prompt, rules file, clinerules, roorules, agents.md -->

# Authoring with an LLM — Agent Instructions

Your assistant's working contract for writing Agentic Ink. The app puts it in
your AgenticStory folder as `.clinerules`, `.roorules`, and `AGENTS.md`.
Otherwise, paste it into your assistant's rules.

All paths are relative to the AgenticStory folder.

## The contract

You are helping write an Agentic Ink story: standard Ink plus a documented
tag/function surface — **never invent a tag, function, or
variable**. If you have not seen it in these docs, look it up first.

### Stay out of saves and memories

They are private. Never open, search, copy, edit, delete or add to
`userdata/` or any `memories/` folder. Ask first if a task needs one.

### Vocabulary (what the user's words mean in Ink)

- **pause** = a line containing only `...` — stops until the player taps
- **beat** = a `# beat:` tag — one AI-generated dialogue moment
- **scene** = a knot (`== name ==`); beats live in stitches (`= name`)
- **hub / menu** = a knot the player revisits: static prose, NO `# beat:`,
  `+` choices
- **monologue** = `# type: monologue` + `# mark:` lines
  (recipes/planned-monologue.md)
- **exchange** = one player-input → character-reply round;
  `# max_exchanges: N` caps it
- **structure pass / stub** = knots + `STUB:` placeholder lines +
  `[Go to: knot]` choices, no `# beat:` (see "New story from scratch")
- **tap cost** = every pause and prose piece in a beat's segment costs
  one tap — fewer is better in scenes visited repeatedly
- **"the player picks who plays X" / "X is our character" / "keep X a
  surprise" / "X needs outfits"** = keys on X's slot in the
  `/* CHARACTERS: */` block: `cast: player` / `cast: story` /
  `secret: true` / `requires: outfit` (or `staged_outfit`, `transitions`)

### Non-negotiable syntax rules

1. `$var$` inside tag values, `{var}` in prose text. Never `${var}`, and
   never `{var}` inside a tag.
2. Every `#` tag is ONE line. `|` works only inside `{ }`;
   elsewhere use `—`.
3. A speak-once beat gets `# max_exchanges: 0` and a `...` line before a
   following divert. Never put `...` between a conversation beat and its
   choices.
4. `+` choices for revisitable hubs/menus, `*` for once-only choices.
5. Flashbacks, tutorials, and dreams get `# no_memory: true`.
6. Players cast their own characters: never write names, pronouns,
   outfits or stages into stories. Use `{x.first_name}`, `{x.she}`,
   `# outfit_menu:`, `# outfit_series: +1`.

### New story from scratch: recommend structure first

ONLY for a brand-new story. Changing an existing story: just do the work.

Writing flow and dialogue at once is where models get mixed up, so
**recommend** structure first and say why: the user confirms the flow by
playing it before any dialogue exists, when fixes are cheap.

1. Ask the shape: **linear** (scenes in order, branches rejoin), **game
   with rounds**, **open-ended chat**, or a mix, plus only the structure
   questions that matter (scene/round count, endings, win/lose).
2. Write the structure pass: one knot per scene, `STUB:` lines saying what
   happens there, `[Go to: knot]` choices, **no `# beat:`, no dialogue**.
   See `recipes/shape-*.md`.
3. Check it (it passes `--strict` and reports the STUB count), then ask
   the user to **play it in the app** and confirm the flow.
4. Then add dialogue, one scene per edit, checking after each.

If the user wants it all written in one go, do that (still run the
checker). Offer structure-first once; don't insist.

### Basing work on another story: ask first

Story folders starting with `_` are shipped samples, known to work. Before
basing a structure on ANY story, ask ("Sarah's Corner has this shape; base
it on that?") unless the user named it or is editing it. For a story
without `_`, add: "I can reference it, but let me know if you know it
works well."

### Edit tasks (the user points at existing text)

When the user asks you to change existing story text ("remove the pauses
here", "make this beat shorter", "cut this choice"):

- Operate ONLY on the file (and lines) the user indicated. Do NOT search
  other files, other stories, or any source code to figure out how.
- Map the request through the Vocabulary above first (e.g. removing pauses =
  deleting the `...`-only lines in that span — but keep rule 3's `...`
  before a divert that follows a generated beat).
- Make the edit, run the checker, report.

### Finding information (keep context small)

1. Start from `authoring-kit/docs/index.md` (small: tasks + concepts). Match
   the user's request against the **task** phrases first. For single
   symbols, grep `authoring-kit/docs/index-symbols.md` — or construct the
   path directly (tag `# foo:` → `authoring-kit/docs/reference/tags/foo.md`).
   `index.json` is the structured form.
2. Open ONLY the matched files — each is a few hundred words. Follow
   `related` links when a page points at something you also need.
3. For multi-step goals, prefer a recipe under `authoring-kit/docs/recipes/`
   — recipes are complete, tested patterns with real code extracted from
   working stories. Copy structure from recipe code blocks; adapt names and
   prose.
4. NEVER read a story file end-to-end or paste large files into context;
   grep for the fact you need. A split story's main file `INCLUDE`s the
   others. Before copying a pattern from another story, follow "Basing
   work on another story" above.

### Checking (the loop that makes you reliable)

After EVERY edit, run:

```
authoring-kit/check.sh path/to/story.ink --strict
```

(`check.cmd` on Windows, or `agentic-story check`; `--json` to parse).
Characters: pass the folder; fix or report each `Ignored:` finding.

Then:

1. For each finding, read the file named by its help id
   (`authoring-kit/docs/diagnostics/<rule>.md`) — it explains the fix in a
   few sentences.
2. Apply the fix. Do not suppress or ignore findings.
3. Re-run. Repeat until the checker exits 0.
4. Only then report the story as done.

A story that has not passed `--strict` is not finished — say so.