<!-- keywords: INCLUDE, multi-file story, split a story into several files, chapters, more than one ink file, include another file, shared functions file, long story -->

# Splitting a story into several files (`INCLUDE`)

A story can be one `.ink` file or several. The story's **main file** lists
the others with `INCLUDE` lines, and the app loads them as one story: every
knot, stitch, function and variable is visible from every file.

```
stories/night_shift/
  night_shift.ink        ← the main file
  chapters/
    arrival.ink
    the_vault.ink
  helpers.ink
```

```ink
// night_shift.ink
VAR _title = "Night Shift"
VAR _agentic_ink_schema = "2.0"

INCLUDE chapters/arrival.ink
INCLUDE chapters/the_vault.ink
INCLUDE helpers.ink

VAR alarms = 0

-> arrival
```

```ink
// chapters/arrival.ink
VAR badge_shown = false

=== arrival ===
The loading dock is empty.
-> the_vault
```

Split a story when it gets long: one file per chapter or per group of
scenes, each a few hundred lines. The main file then reads as a table of
contents, and you (or an assistant) open only the chapter you are changing.

## The rules

1. **`INCLUDE` lines go in the main file only, above its first knot.** One
   file per line. An included file can't include another.
2. **The path is relative to the story folder** (the folder the main file is
   in), with `/` between folders: `INCLUDE chapters/arrival.ink`.
3. **Names use letters, digits, `_`, `-` and `.` only**, and the file ends in
   lowercase `.ink`. No spaces, no quotes, no `..`, no `./`, no absolute
   paths, at most 4 folder levels.
4. **Spelling must match the file exactly, including upper/lower case.**
   `INCLUDE chapter.ink` does not find `Chapter.ink`, on any OS.
5. **The file must really be inside the story folder.** A symbolic link is
   refused.
6. **Each file is included once.**
7. **An included file can't be named like a main file** (`<folder>.ink`,
   `main.ink`, `story.ink`) at the story root.

## What goes in which file

| | Main file | Included file |
|---|---|---|
| `INCLUDE` lines | yes | no |
| The `CHARACTERS`, `STYLES`, `THEMES`, `WHEELS` blocks | yes | no |
| Story metadata (`VAR _title`, `VAR _agentic_ink_schema`, `VAR _tags`, …) | yes | no |
| The story's first divert (`-> start`) | yes | no |
| `VAR`, `CONST`, `LIST`, `EXTERNAL`, `STORY_STAT` | yes | yes, above the first knot |
| Knots, stitches, functions | yes | yes |

Above its first knot an included file holds only declarations, comments
and blank lines. Story text, tags, diverts and logic go inside a knot.

A file made only of declarations (a `variables.ink`) or only of functions
(a `helpers.ink`) is fine.

## Checking

Check the main file. The files it includes are read from the same folder
and checked with it:

```
authoring-kit/check.sh stories/night_shift/night_shift.ink --strict
```

If you pass an included file instead, the checker checks the whole story
from its main file and says so. A finding in an included file names that
file and its line:

```
ERROR [compile-error] stories/night_shift/chapters/arrival.ink:12: ...
```

An `.ink` file that sits in the story folder but that no `INCLUDE` names
is not part of the story. The checker warns about it
([`ink-file-not-included`](../../diagnostics/ink-file-not-included.md)).

| Finding | Meaning |
|---|---|
| [`include-path`](../../diagnostics/include-path.md) | The path is not a plain path inside the story folder |
| [`include-placement`](../../diagnostics/include-placement.md) | An `INCLUDE` below a knot, in an included file, or twice |
| [`include-not-found`](../../diagnostics/include-not-found.md) | No such file, or the spelling differs in case |
| [`include-outside-story`](../../diagnostics/include-outside-story.md) | A symbolic link |
| [`include-limits`](../../diagnostics/include-limits.md) | More than 100 files, a file over 1 MB, or over 4 MB in total |
| [`include-file-content`](../../diagnostics/include-file-content.md) | Story text above an included file's first knot, or a block or metadata VAR in an included file |
| [`include-not-loaded`](../../diagnostics/include-not-loaded.md) | The checker was not given the included files |

## Pitfalls

- A line of story text can't start with the word `INCLUDE`: it is read as
  an include. Reword it ("Include me in this.").
- A commented-out line (`// INCLUDE old.ink`) is ignored, as you'd expect.
- Renaming or moving an included file means changing its `INCLUDE` line.
  Knot names don't change, so diverts keep working.
- Editing any file of a story makes older saves show "story updated", the
  same as editing a single-file story.

## Differences from stock Ink

In stock Ink an included file may include others, and text above its first
knot plays at the `INCLUDE` line. Here neither is allowed, so a story that
follows the rules above plays the same in both.
