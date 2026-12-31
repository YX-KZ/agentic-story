<!-- keywords: define character outfits, outfit folders, outfit series stages, transition images, character looks -->

# Defining outfits in the character file

Outfits are the CHARACTER side of the outfit system: the TOML declares
each look and its image folder; stories switch looks with
[`# outfit:`](../tags/outfit.md) and step series with
`# outfit_series:` / transition knots. A story never defines outfits — it
asks for them, and characters who lack the media degrade gracefully.

## A simple outfit

```toml
[outfit]
default = "trenchcoat"            # worn when a story asks for `default`

[outfit.trenchcoat]               # images in characters/<id>/trenchcoat/
prompt = "long grey trenchcoat, collar up, city rain"  # REQUIRED — the look,
                                  # used by media search
tags = ["noir", "street"]         # extra search keywords
# folder = "coat_photos"          # media folder override (defaults to the name)
# label = "Work coat"             # short speakable identity (outfit requests)
# fits = "rain, stakeout, formal" # what requests this outfit satisfies
# beat_hint = "She's working."    # dialogue direction while it is on
```

Characters start UN-worn (their root images). `# outfit: none` returns to
that; `# outfit: default` selects the declared default.

## What each field feeds

Four selection paths read the outfit metadata — this is what gets searched
where:

| Field | Feeds |
|---|---|
| `label` | What is selected — spoken in dialogue, the [`# outfit_menu:`](../tags/outfit-menu.md) row title, and the `<slot>_request_label` VAR. Short and speakable. |
| `prompt` | What the media should depict — the dialogue prompt's current visual state, the `# outfit:` selector's search text, and the fallback for `fits`. |
| `fits` | What player requests map here — the [`# outfit_request:`](../tags/outfit-request.md) matcher's search text, the menu row description, and the `<slot>_request_desc` VAR. Broad and synonymous on purpose. |
| `tags` | Extra keywords appended for both LLM selectors (and `# outfit_not:` exclusions). |

The `# outfit_menu:` list itself is UI-only — no LLM reads it.

## Menu thumbnails (`thumbnail.<ext>`)

Each `# outfit_menu:` row shows a **square** thumbnail from the outfit's
folder (a series outfit uses its stage-1 folder): a file named exactly
`thumbnail.<ext>` always wins; otherwise the folder's first image; an empty
folder shows a placeholder. Author it square (e.g. 256×256). The basename is
reserved — a `thumbnail.*` file is excluded from scene-media selection, so
your UI square never appears as story media.

## A series — numbered stages

For progressive states (a disguise going on, armor coming off), number the
tables; stage N's images live in `<folder>/<N>/`:

```toml
[outfit.disguise.1]
label = "street clothes"
prompt = "hoodie and jeans, blending into the crowd"

[outfit.disguise.2]
label = "full disguise"
prompt = "wig, glasses, delivery uniform"
beat_hint = "In character as the courier — stay in the role."
```

Stories advance with `# outfit_series: +1` or a
[transition knot](../tags/outfit.md) (which auto-advances on entry).

The stages belong to the character, not the story. Wearing a series
outfit (`# outfit:`, or committing an `# outfit_menu:` pick, where the
series is one row) always starts at stage 1, and each `+1` moves one stage
on. A story never lists stage labels, never maps a pick to a stage number,
and never assumes a stage count: another character's series may have 3
stages or 10. To know where the series is, read `<slot>_outfit_index`,
`<slot>_outfit_count`, and `<slot>_outfit_at_end`.

## Transition moments

Optional footage played when the series ENTERS stage N — images in
`<folder>/t<N>/`; characters without that folder skip the transition knot
cleanly:

```toml
[outfit.disguise.transition.2]
label = "putting on the disguise"
prompts = ["adjusting the wig in a cracked mirror"]
```

This folder convention is what keeps stories portable: a story written
with transitions plays them for characters who have the footage and
jump-cuts for characters who don't.

## Getting picked for outfit-heavy parts

A story can say what a part needs with `requires:` on its slot
([`/* CHARACTERS: */`](../blocks/characters.md)): `outfit`, `staged_outfit`
(a series of 2+ stages, optionally `min_stages: N`), or `transitions`. On the
launcher's cast screen, characters that meet it are listed first for that
part. The others are marked with what they lack, such as "Missing: transition
images", and can still be picked. A transition only counts once its
`t<N>/` folder actually holds images. Declaring the TOML table isn't enough.

**See also:** [creating a character file](character-files.md),
[story-side outfit tags](../tags/outfit.md),
[outfit requests](../tags/outfit-request.md).
