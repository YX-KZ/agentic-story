<!-- keywords: create a character, make a new character file, character toml, character personality, character voice, add a character to the app -->

# Creating a character file

A library character is a folder in the app's `characters/` directory
holding a TOML definition plus the character's images:

```
characters/
  mara_quinn_harbor/
    character.toml       ← the definition (this page); mara_quinn_harbor.toml also works
    portrait.png         ← images anywhere in the folder, subfolders fine
    portrait.txt         ← optional same-name sidecar describing an image
    image_vectors.bin    ← made by the app; ship it
    memories/            ← written by the app as you play — never ship or edit it
```

What you write (definition and images) is the character's **Soul**. The app
never changes it, even when a player resets the character's memories.

**Name the folder `first_last_<suffix>`** — `mara_quinn_harbor` for the Mara
Quinn written for a story called Harbor. The folder name is the
character's id: it is what a story's `default:` names, and two characters
can't share it. A plain `mara` collides with every other Mara anyone
writes; the display name stays whatever `name =` says.

**Prefer `character.toml`.** The app also finds `<folder name>.toml`
(handy when several characters are open in one editor), but
`character.toml` keeps working if the folder is ever renamed, and
`memories/` moves with it.
See [sharing](../concepts/media-selection.md#sharing-your-images-with-players).

Give every image a same-name `.txt` description (`portrait.png` +
`portrait.txt`): the story's media picker chooses images by their
descriptions. The root `thumbnail.<ext>` is launcher art and needs no
description.

Fastest start: copy the annotated built-in (`characters/aria_vale_base/`) to a
new folder name and edit the copy. Keep `#:schema ../character.schema.json`
as the first line — with the *Even Better TOML* editor extension it gives
autocomplete and error checking for every field.

## Required fields

- `name` — display name (launcher, dialogue nameplates).
- `personality` — freeform prose sent to the model as who the character
  IS: tone, background, quirks, what they know and refuse to know.

**One TOML rule:** every simple field (`name`, `tags`, `memory`,
`temperature`, …) must appear BEFORE the first `[section]` header, or TOML
assigns it to that section.

## Recommended fields

- `tags` — launcher categorization. A character sharing more tags with a
  story slot's `tags:` is listed higher in that part's picker. Outfits
  count too: for a part that `requires:` an outfit, a staged outfit, or
  transitions, characters that have them are listed first
  ([outfits](outfits.md#getting-picked-for-outfit-heavy-parts)).
- `pronouns`, `first_name`, `last_name` — how the model and story text
  refer to the character; see [names and pronouns](#names-and-pronouns).
- `memory` — recall vividness 0–10 (default 7; 0 = no memory at all).
- `temperature` — sampling temperature (default 0.7); lower = consistent,
  higher = surprising.
- `interjection_topics` — what they'll butt in about as a bystander in
  group scenes (stories can override per scene).
- `action_style` — how they frame real-world action prompts.
- `[voice_examples]` — named example lines (`greeting`, `threat`, …) that
  anchor the voice.
- `[patterns]` — behavioral rules (`information_gathering`,
  `failure_handling`).
- `[boundaries]` — `will_do` / `wont_do` hard limits the character
  deflects no matter what.
- `[standing]` / `[willing]` ladders — see below.
- `[outfit]` tables — switchable looks; see
  [character outfits](outfits.md).

## Names and pronouns

```toml
name       = "Reyes Mendez"   # the display name: {coach} in story text
first_name = "Reyes"          # {coach.first_name}
last_name  = "Mendez"         # {coach.last_name}
pronouns   = "he/him"
```

Stories write whatever pronoun their author pictured (`{coach.she}`,
`{coach.her}`, `{coach.him}` …), and players read this character's word
([names and pronouns in story text](../concepts/names-and-pronouns.md)).
The model gets `pronouns` too.

- `first_name` / `last_name` — optional; each falls back to `name`.
  Letters, spaces, apostrophes, hyphens and periods, starting with a
  letter; at most 32 characters.
- `pronouns` — a built-in set: `"she/her"`, `"he/him"`, `"they/them"`,
  `"it/its"`, `"xe/xem"`, `"ze/hir"`, `"ze/zir"`, `"ey/em"`, `"fae/faer"`,
  `"ve/ver"`, `"e/em"`, `"per/per"`. Any other set: write all five forms
  in this order, subject/object/possessive/possessive pronoun/reflexive:
  `"zhe/zhim/zhis/zhis/zhimself"`. Mixed (`"she/they"`): story text uses
  the first set. Letters, apostrophes and hyphens; at most 16 characters
  per form, 64 in total. Missing → story text uses they/them.

A value that breaks these rules loads with a warning and is ignored, so
it never reaches story text or the model.

## Relationship ladders — how numbers become behavior

Every character carries three built-in relationship stats, stored in the
character folder's `memories/state.yml`: `familiar` (meeting counter,
auto-incremented once per story session), `standing` (how they FEEL,
−100..100) and `willing` (what they'll DO, −100..100), moved by stories
via [`# stat:`](../tags/stat.md) — the full dynamic is
[relationship stats](../concepts/relationship-stats.md). The ladders are
YOUR half of it: they translate values into stage direction injected
automatically as the numbers move:

```toml
[standing]
-100 = "Cold, clipped, done with them — give nothing away."
0    = "Neutral. Professional; no warmth earned yet."
50   = "You like and respect them. Warm and candid."
```

Each key is where a band starts; it applies until the next key. Always
author the floor (−100, or 0 for an optional `[familiar]` ladder) — a
missing floor is a load error.

## Checking a character

Run the checker on the folder after every edit:

```
authoring-kit/check.sh characters/mara_quinn_harbor --strict
```

(`check.cmd` on Windows, or `agentic-story check <folder> --strict`; add
`--json` to parse it.) A folder of characters, or a story folder (its own
cast), checks them all. It reports what the launcher would, plus anything
you wrote that the app ignores. Those messages start with `Ignored:`: a
field TOML put inside a `[table]` because it comes after the header, a
field the app doesn't use, a description with no image beside it, an
outfit with no images. Fix each one or decide it's intended. Images
without a description are listed too.

## Forward compatibility

Unknown field names load with a warning (⚠ badge on the launcher card) —
typos are caught by the editor schema while you type. Bad TOML syntax and
wrong value types are hard errors. The character format is 2.0, and 2.x
only adds optional fields. Leave `format` out: that means 2.

**See also:** [slots vs. characters](../concepts/slots-vs-characters.md)
— a character file is a permanent person, distinct from the story roles it
gets cast into.
