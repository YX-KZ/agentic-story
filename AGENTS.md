# Agentic Story — rules for coding agents and contributors

A local-first interactive storytelling app: Tauri (Rust) + Svelte +
llama.cpp. Stories are written in Agentic Ink (an extended Ink dialect),
characters are TOML files, and every model call, file read and state change
is visible in the app's Transparency Pane.

These rules apply to every coding agent (Codex, Claude Code, Cline, …) and
to human contributors. If a `CLAUDE.md` file exists at the repository root,
it holds the maintainer's local rules: read it in full and follow it too.

**Source of truth:** working code > working examples > documentation.
Working examples: `stories/_sarah_street_corner/` (linear),
`stories/_debrief/` (open chat), `stories/_showcase/`,
`stories/prison_systems_test/`, `characters/aria_vale_base/aria_vale_base.toml`.

---

## 1. API and data stability

- **Agentic Ink 2.0 is the public API, and it only grows.** Changes are
  additive (2.1, 2.2, …), and breaking changes wait for a 3.0. The 1.x
  schema numbers were the 2.0 beta: a 1.x header still loads and means the same as 2.0.
  New stories declare `VAR _agentic_ink_schema = "2.0"`.
- **Character files are at 2.0 too, with their own version number.** Fields are
  added, always optional. Removing or renaming one, or changing what it means
  or its default, is breaking and waits for `format = 3`. The two versions
  move separately. A file with no `format` counts as 2; `format = 1` was the
  beta and means the same. The public promise for both formats is
  `guides/API_STABILITY.md`.
- **A breaking change needs maintainer approval before you write it.** That
  covers the Character TOML schema, the Bridge API
  (`src-tauri/src/commands/*` + `src/lib/bridge.ts`), Ink tag names and
  meanings, and the on-disk formats (`memories/state.yml`, `stats.yaml`, `.mv2`,
  saves). Open an issue with a short proposal: what changes, what breaks,
  which examples must be updated.
- **Player data is never wiped.** The app never deletes or recreates a
  player's file. A breaking format change ships with a converter that keeps
  the originals, and deleting data is only ever the user's own explicit
  act.
- **Never rename a shipped story or character folder.** The folder name is
  the identity key. A character folder keeps its own memories through a
  rename, but every reference to it breaks: stories' `default:`, saves and
  story stats. A renamed story folder orphans its saves and stats.
- No versioning layers or per-version behavior forks: a new capability is
  a new, opt-in name, and old stories keep behaving exactly as before.

## 2. Ink work is done only when it passes the gate

The customized Ink (vendored inkjs fork + preprocessor) breaks in
non-obvious ways. Before writing `.ink`, read
`guides/INK_EXTENSIONS.md`, `guides/INK_REFERENCE.md` and `authoring-kit/docs/`.

```bash
pnpm test:stories                       # compiles ALL stories + playthroughs + strict audit
scripts/audit_ink.sh stories/x/x.ink    # strict beat/prose audit on the files you touched
```

An `.ink` change is done when `pnpm test:stories` passes and the audit of
your files is clean, or you have reported each finding as intentional.

**Conformance fixtures test the API.** `stories/conformance_*_test/` and
`src/lib/conformance/` may be edited when the change is intended. Before
editing one, ask whether community stories would behave substantially
differently; if so, it is a breaking change (§1). Never edit one only to
make a failing test pass. A new story with real flow
gets a playthrough test like `src/lib/prisonSystemsTest.test.ts` (compile,
walk to END, assert the visited knots).

**Ink non-negotiables:**

1. `$var$` in prose tags, `{var}` in text. Never `${var}`, and never
   `{var}` inside tags. Allowlist: `EXPANDABLE_TAG_KEYS` in
   `src/lib/inkTagRegistry.ts`.
2. A tag is ONE line. The pipe `|` is Ink syntax inside `{ }` only
   (sequences `{a|b}`, conditionals `{x: a|b}`). A bare `|` in tags,
   prose or choice text is a compile error: use `—`, or `\|` for a
   literal pipe.
3. `# max_exchanges: 0` for a beat that should speak once and stop (before
   choices, before diverts).
4. `# beat:` + prose in one segment plays in document order, one tap per
   piece. Each shared segment costs a tap, so looping or menu scenes use
   static prose with no beat. Monologues must not mix with prose.
5. A knot with only tags before its first stitch crashes: add an explicit
   `-> first_stitch`.
6. Put `...` (a pause) after a beat that's followed by a divert, or the beat
   stacks into the next scene. A `...` never cancels a conversation, so
   never put one between a conversation beat and its choices. Logic-only
   knots (tags + divert) fire their tags at knot exit.
7. `# no_memory: true` for flashbacks, cutscenes and tutorials, or fake
   dialogue becomes real memory.
8. Declare characters in the `/* CHARACTERS: */` block, not with
   `CHARACTER x = "..."` lines.
9. `+` choices for revisitable hubs and menus, `*` for once-only choices.
10. Only character stats, `.mv2` memory and `STORY_STAT` survive between
    sessions. `PERSIST` is a reserved keyword and a hard error.
11. Scene = knot, beats = stitches. No stitch names starting with
    `function`. No `->` inside string arguments: pass bare stitch names.
12. `INCLUDE` goes in the story's main file only, above its first knot,
    with a path inside the story folder (§7). No line of story text may
    start with the word `INCLUDE`.

## 3. Everything flows through the Bridge API

Every file read, model call and state change is logged to the Transparency
Pane; no code may bypass that. A feature that changes state (character
stats, game state, facts, settings) follows one path:

Rust command (`src-tauri/src/commands/*.rs`, registered in `lib.rs`: load →
modify → **save immediately** → emit event) → `bridge.ts` wrapper (camelCase
params; Tauri converts them) → a frontend listener updates the Svelte
stores → the Transparency Pane shows it (Ctrl+D).

Anti-patterns: in-memory-only mutation; saving only at session end; state
changes the pane can't see; parallel sources of truth.

## 4. LLM slot contract (KV-cache discipline)

Every LLM call explicitly picks a slot; never rely on llama-server's default
routing.

| Slot | Owner | Cache |
|------|-------|-------|
| 0 | Scratch / embedding spillover | no cache guarantee |
| 1 | Memory-query helpers, scoring, short calls | usually `cachePrompt: false` |
| 2 | Memory compaction | `cache_prompt: true` |
| 3+ | Dialogue ONLY, one slot per story character | `cachePrompt: true` |

- The slot pool is sized at story load only
  (`n_parallel = 3 + min(numChars, max_character_slots)`). That's the only
  time a llama-server relaunch is allowed, plus one exception: after a
  classified engine failure, `recover_engine_with_model` may relaunch with a
  smaller model and the same slot layout, followed by a remount from
  autosave. `setupDialogueSlots()` maps character i → slot 3+i and prefills
  the system prompts; overflow characters share the last slot.
- No helper, media, scoring or embedding call may touch slots 3+.
- `id_slot` is a hard pin, but llama.cpp silently wraps an out-of-range
  value, so the `validate_slot` guard in `llm_commands.rs` rejects it; never
  bypass that guard. `/v1/embeddings` ignores `id_slot`.

## 5. Frontend invariants

- **`advanceAndCollect()` in `StoryPlayer.svelte` is the single pipeline**
  for all Ink content, sync and async. New `# tag:` handlers go in one place,
  inside that loop's processing section. Never special-case async content.
- **New UI is controller-usable by construction.** Every interactive element
  is a real focusable (`<button>`, `<a>`, `<input>`, `<select>`, or
  `role` + `tabindex`). Every popup is `role="dialog" aria-modal="true"` (or
  `role="menu"`) with `data-pad-back` on its cancel control. Raw input
  (analog, quick-time events) uses a scoped
  `claimController({ raw: true, scope })` from
  `src/lib/input/controllerInput.ts`; never call `navigator.getGamepads()`
  yourself. A new popup adds one row to
  `src/lib/input/modalReachability.test.ts`.
- **Buttons, popups and panels use the shared classes** in
  `src/lib/styles/dialog-system.css`; its header says which button to use
  where. Don't restyle them in a component (`dialogSystem.test.ts` checks).
- **Vendored inkjs:** the source is `packages/inkjs-async/src/engine/Story.ts`;
  the runtime is the built `src/lib/ink/ink-full.mjs`. After any inkjs change,
  run `pnpm build:ink`, or the change silently doesn't take effect. Don't copy
  the bundle by hand: the script keeps the `// @ts-nocheck` pragma that stops
  `pnpm check` from reporting the minified bundle.

## 6. Backend invariants

- **One directory walker: `crate::fs::walk_files`** (`src-tauri/src/fs/walk.rs`).
  All recursive discovery of media and content goes through it; don't write
  a new `read_dir` recursion or a new image-extension list. The canonical
  list is `IMAGE_EXTENSIONS` in `fs/walk.rs`; filter with `crate::fs::is_image`
  or `classify_media`.
- **Media identity is the full path, never the basename,** so identically
  named files in different subfolders stay distinct.
- **A content file opened by name must be a real file, not a link.** Story
  and character folders arrive as unpacked archives, and an archive can
  carry a symbolic link to any file on the machine. Before reading a file by
  name inside such a folder, check it with `crate::fs::entry_kind` and
  refuse a link with `crate::fs::linked_file_error` (the message names the
  file, never the link's target). `Path::exists`, `is_file` and
  `read_to_string` all follow links. The walker already skips them. The
  main `.ink` file and the character definition do this; a story or
  character *folder* that is itself a link is the user's own setup and
  stays allowed.
- **Never persist an absolute path into the user folder.** The folder can
  live anywhere and move. Store paths with `AppPaths::store_content_path` /
  `store_model_path` and read them back with `resolve_content_path` /
  `resolve_model_path`; older absolute values go through `stored_path::rebase`
  on load. Never hash an absolute path or an exact mtime into a signature;
  freshness checks use `stored_path::same_file_stamp`.

## 7. Story and character folders

The folder name is the id for both stories and characters (see §1: never
rename a shipped one). Two file names are valid for several files below.
That is intended, not an inconsistency: don't "fix" a folder to match its
neighbours.

### Story folder

```
stories/<story_id>/
  <story_id>.ink        ← main file; else main.ink, else story.ink
  chapters/one.ink      ← optional: more .ink files, each named by an INCLUDE line in the main file
  thumbnail.<ext>       ← optional launcher art (root only; never scene media)
  media/…               ← images/audio/video ANYWHERE in the folder; media/ is a convention
  some_image.png
  some_image.txt        ← optional same-name sidecar describing that image
  characters/<slot>/    ← the story's own cast (same shape as a library character)
  image_vectors.bin     ← image and caption vectors, written by the app: ship it
  memories/             ← story.mv2 (+ .idx, .embeddings.bin) + stats.yaml, written
                          by the app while playing: never ship, commit or edit
```

- The story's media is every media file under the folder except
  `characters/`, any `memories/` folder, the root `thumbnail.<ext>`, and
  hidden folders. Other subfolder names are the author's own organization.
- **`memories/` belongs to the app,** in a story and in a character. The
  story's own `memories/` holds what happened in that story. Each cast
  member's `characters/<slot>/memories/` holds what that character
  remembers. The two are separate and never merged. A story or character is
  shared by leaving out every `memories/` folder, so never put a file of
  your own in one: media there is ignored, with a warning in the
  Transparency Pane, and git ignores the whole folder. All code resolves the
  story's files through `src-tauri/src/modules/story_files.rs`; don't join
  `story.mv2` or `stats.yaml` onto a story folder yourself.
- **A story is its main file plus the files that file INCLUDEs.** `INCLUDE`
  lines go in the main file only, above its first knot, and each names an
  `.ink` file inside the story folder (any subfolder name; a path relative
  to the story folder). An included file is never a story of its own, and
  above its first knot it holds only declarations. The `CHARACTERS` block
  and the story metadata VARs stay in the main file. Rules and error list:
  `authoring-kit/docs/reference/concepts/multi-file-stories.md`.
- **Included files are read in one place.** `agentic_checker::include`
  (`src-tauri/checker/src/include.rs`) resolves, checks and reads them for
  the app and for `agentic-story check`: path form, no links, exact
  spelling, canonical containment in the story folder, size limits. The
  compiler never opens a file: `src/lib/inkInclude.ts` merges what Rust
  read into one source and maps lines back to files. Don't add a second
  reader, and don't hand the JS side a path to open. `inkIncludeNode.ts`
  is the same rules for vitest and `pnpm ink:check` only; the case table
  in `src/lib/conformance/include_cases/` runs against both.
- A test or script that loads a story reads it with `readStory(name)`
  (`src/lib/conformance/walk.ts`) or `readStoryFile(path)`, never by reading
  `<name>.ink` alone: a multi-file story does not compile from its main file.
- A `_` prefix (`_showcase`) marks a sample that ships with the app and is
  refreshed when the app is updated. Copy it to a name without `_` before
  changing it.
- **An app update overwrites shipped files but never removes one.** This
  covers the samples, the bundled characters and the authoring kit
  (`src-tauri/src/fs/seed.rs`). A file you delete, move or rename stays in the
  user folder of everyone who had it, and a leftover image can still be picked
  for a scene. So replace a file under its exact name, extension included
  (new art for `photo.png` stays `photo.png`), and its `.txt` too. If a file
  really has to go, say so in the pull request: deleting it from the
  repository does not take it back from anyone.
- New stories declare `VAR _agentic_ink_schema = "2.0"` and their cast in
  the `/* CHARACTERS: */` block (§2).

### Character folder

The library (`characters/<id>/`) and a story's own cast
(`stories/<story>/characters/<id>/`) use the same folder shape:

```
characters/<id>/
  character.toml        ← definition (preferred); <id>.toml also works
  thumbnail.<ext>       ← optional launcher art (root only; never scene media)
  portrait.png          ← images anywhere in the folder, subfolders fine
  portrait.txt          ← optional same-name sidecar describing that image
  <outfit>/…            ← outfit images (see the [outfit.<name>] tables)
  lora/                 ← optional
  image_vectors.bin     ← image and caption vectors, written by the app: ship it
  memories/             ← memory.mv2 + state.yml, written by the app: never ship, commit or edit
```

- **Name new folders `first_last_<suffix>`** (`sarah_baker_hunter`) so
  authors don't collide. The display name is whatever `name =` says.
- **Definition file lookup:** `<id>.toml`, then `character.toml`, then the
  folder's only root-level `.toml`. If both of the first two exist,
  `<id>.toml` wins and the launcher warns. Keep exactly one. New
  characters use `character.toml`, because it survives a folder rename.
  Both names appear in the shipped examples (`aria_vale_base/aria_vale_base.toml`,
  `sarah_baker_base/character.toml`), and both are correct.
- **Story-owned cast:** a CHARACTERS-block slot without `default:` is
  generated as `characters/<slot>/<slot>.toml`, with a first comment line
  `# agentic-story: generated from the CHARACTERS block …`. The app
  regenerates that file whenever the block changes, so edit the block and
  not the file. A hand-written `<slot>.toml` or `character.toml` in that
  folder is never overwritten, and the block's `personality:` is then
  ignored.
- **Precedence:** a library copy wins over a story's own copy, which wins
  over an inline definition.
- Never write a memory into a character's store unless that character
  witnessed it: everything in a character's own store is read as theirs.

### Image vectors (`image_vectors.bin`)

The app writes this file when it indexes a folder's images. Rows are keyed by
the content of each image and caption, so the file works on every PC, and
players who get it don't index those images again. Anything local (paths,
sizes, file times) belongs in `userdata/cache/image_files/`, never in it.

After you add or edit an image or caption in a bundled sample, update its file:
`cargo test --test shipped_image_vectors -- --ignored --nocapture` from
`src-tauri/` (needs the image-search and caption models). `pnpm test:rust`
fails until you do. In any other folder git ignores the file.

### Character TOML formatting

Copy the annotated reference `characters/aria_vale_base/aria_vale_base.toml`.
It documents every field. Shorter real files:
`characters/sarah_baker_base/character.toml`,
`stories/_coach_workout/characters/reyes_mendez_coach/character.toml`.

1. **First line:** `#:schema <relative path>/characters/character.schema.json`.
   That is `../character.schema.json` in the library and
   `../../../../characters/character.schema.json` in a story's cast.
2. **Top-level scalars come before the first `[table]`.** These are
   `name`, `tags`, `first_name`, `last_name`, `pronouns`, `memory`,
   `temperature`, `interjection_topics`, and the multi-line strings
   `personality` and `action_style`. TOML assigns anything written after a
   table header to that table.
3. **Required:** `name`, `personality`. **Recommended:** the rest of the
   list above, plus the tables, in this order: `[voice_examples]` (named
   multi-line lines), `[patterns]` (`information_gathering`,
   `failure_handling` arrays), `[boundaries]` (`will_do`, `wont_do` arrays),
   the `[standing]` / `[willing]` ladders (and an optional `[familiar]`
   ladder), then the `[outfit]` / `[outfit.<name>]` tables.
4. **Ladders:** the keys are band starts written as bare integers
   (`-100 = "…"`, `0 = "…"`, `50 = "…"`). The floor key is required:
   `-100` for standing/willing, `0` for familiar. A missing floor is a load
   error.
5. Unknown fields load with a warning. Bad TOML syntax and wrong value
   types are hard errors. Don't touch `format = N`: it gates breaking
   changes.
6. Every scene image gets a same-name `.txt` description
   (`photo.png` + `photo.txt`). The root `thumbnail.<ext>` is launcher art
   and needs none: nothing reads a description of it.

### Checking a character

A character change is done when the character checker passes:

```bash
pnpm character:check characters/<id>          # one character
pnpm character:check stories/<story>           # a story's own cast
agentic-story check <folder> --strict --json   # the shipped form
```

It runs the app's own loader, so it reports exactly what the launcher
would, plus what the loader can't see: a field that TOML put inside the
wrong table, fields this app version ignores, descriptions with no image,
images with no description, outfit folders with no images, extra
definition files, and hand edits to a generated file. A finding whose
message starts with `Ignored:` means something the author wrote has no
effect. Fix it, or tell the user. Never drop the information silently.
`--strict` fails on warnings. Exit codes: 0 pass, 1 fail, 2 usage.

Full field reference: `authoring-kit/docs/reference/characters/character-files.md`.
Outfits: `authoring-kit/docs/reference/characters/outfits.md`.
The CHARACTERS block: `authoring-kit/docs/reference/blocks/characters.md`.

## 8. Design principles (tiebreakers)

1. **Privacy:** local-first, no telemetry or accounts, everything visible in
   the Transparency Pane, the user owns the data folder.
2. **Independently swappable pillars:** any character works with any story;
   stories may suggest characters but never require them.
3. **Separation of control:** the story controls aesthetics; the user
   controls input method and accessibility.
4. **Graceful degradation:** no GPU → CPU; no matching media → placeholder;
   fully offline-capable.
5. **Characters only know what they've witnessed** (no spoilers); output
   streams.
6. **Defaults work,** so creators can focus on content.

## 9. Development

```bash
pnpm tauri dev        # run the app (never bare `pnpm run dev`: no Tauri shell)
pnpm test             # all vitest tests
pnpm test:stories     # story compile + playthrough + strict Ink audit gate
pnpm test:rust        # cargo tests
pnpm check            # svelte-check
pnpm tauri build      # full desktop build
pnpm docs:generate    # regenerate authoring-kit/docs
pnpm ink:check <file> # story checker CLI
pnpm character:check <folder>  # character checker (a character, characters/, or a story folder)
```

CI runs `pnpm check`, `pnpm test`, `pnpm test:stories` and `pnpm test:rust`
on every push and pull request. The Rust tests run with warnings denied
(`RUSTFLAGS="-D warnings"`), so a new Rust warning fails CI: fix it rather
than adding an `#[allow]`. Tauri command parameters are snake_case in Rust
(Tauri sends them to JavaScript as camelCase).

- **The authoring kit is generated.** Editing `inkTagRegistry.ts`,
  `inkCatalogNotes.ts`, `inkLint.ts` rules or a `stories/recipe_*` fixture
  means running `pnpm docs:generate` in the same change. Editing the checker
  (`inkCheck.ts`, `inkAudit.ts`, `inkLint.ts`, `inkPreprocessor.ts`,
  `inkEngine.ts`, `inkInclude.ts`, the vendored compiler) means running
  `scripts/build-checker.sh`. CI fails on stale output.
- **Shipped content links only into the kit.** The `_` sample stories,
  bundled characters, `character.schema.json` and the kit may reference
  only `authoring-kit/docs/...`; `src/lib/shippedContent.test.ts` enforces
  it.
- **Never commit:** `models/`, `userdata/`, `build/`, anything in a
  `memories/` folder (a story's, a character's, a cast member's), `.mv2`,
  `.embeddings.bin`, play-state YAMLs. `src/lib/trackedPlayerData.test.ts`
  fails when one is tracked. The one exception is
  `src-tauri/tests-fixtures/player_data/`: synthetic golden files from a
  checked-in builder. A committed `vN/` folder there is frozen; add `vN+1/`.
- Never run two `pnpm tauri dev` / `pnpm tauri build` instances at once
  (port and file-lock conflicts).
