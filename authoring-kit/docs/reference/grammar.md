<!-- keywords: tag value syntax, variable expansion in tags, duration format, dollar sign variables -->

# Tag value grammar

One set of rules covers every tag value; the checker enforces them.

## Variable expansion — the rule everyone gets wrong once

- `$var$` expands inside **prose tags** (`# beat:`, `# memory_event:`, …).
- `{var}` expands in **story text**.
- Never `${var}` (truncates at `$`) and never `{var}` inside a tag (does
  not expand). Structural tags (`# room:`, `# max_exchanges:`, `# stat:`)
  take tokens, not prose — no expansion except where the reference page
  says so.

## Values

- **Durations**: prefer a preset — `very_short`, `short`,
  `medium`, `long`, `very_long`, `marathon`. The player gives each preset a
  range in Settings → Timers and every timer draws a time inside it (defaults
  1–3, 8–15, 15–30, 30–70, 60–120, 150–400 s). A plain number
  of seconds (`20`, `12.5`) is for a time the story itself states. Unit
  suffixes (`10s`, `2m`) are errors.
- **Booleans**: `true` / `false`; a bare valueless tag means `true`.
  `on`/`off` and `blocked`/`open` are enums — spell them exactly.
- **Comma lists** (`# room: a, b`): tokens trimmed, empties dropped. No
  quoting, no JSON.
- **Deltas** (`# stat: slot, name, <delta>`): `+`, `-`, or `=` followed by
  a number, dice (`2d6`), or `ran(min,max)`.
- **One value per tag** — options ride companion tags (the `# media_*`
  pattern), never `key=value` pairs.
- Tag keys are case-insensitive; snake_case is canonical.

## Reserved characters

- The pipe character is Ink syntax inside `{ }`: it separates sequence
  options (`{a|b|c}`, `{~a|b}`) and conditional branches (`{x: a|b}`).
  Outside braces (tags, prose, choice text) a bare pipe is a compile
  error. Use an em dash (`—`), or `\|` for a literal pipe.
- `INCLUDE <path>` splits a story into several files. It goes in the main
  file only, above the first knot, and names an `.ink` file inside the
  story folder ([multi-file stories](concepts/multi-file-stories.md)). A
  line of story text can't start with the word `INCLUDE`.
- Tags are one line each; there is no multi-line tag form.
- A line starting with `*`, `+`, `-`, or `#` is structure — escape with
  `\` for literal text (`\*snickers\*`).
- `//` starts a comment even inside quoted strings — write URLs without
  the scheme (`example.com/path`).

Unknown or misused tags warn and the story still plays; the one hard block
is declaring a newer `_agentic_ink_schema` than the engine supports.

New stories declare `VAR _agentic_ink_schema = "2.0"`. Headers from `"1.0"`
to `"1.17"` are the 2.0 beta: they load and mean exactly the same as 2.0.
