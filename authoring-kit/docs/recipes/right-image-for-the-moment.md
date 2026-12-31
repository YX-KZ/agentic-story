<!-- keywords: show matching image, picture per scene, image search, photo slideshow -->

# Show the right image for each moment of the scene

`# media:` has two modes decided by the value: a real filename
(`cart.jpg`) shows that exact file, instantly; anything else is a
**description** the engine semantically matches against your media
library — the slow, model-driven path. Search once per scene, then cycle
the results for free with `media_next`/`media_random` (the full cost
model is [how an image gets picked](../reference/concepts/media-selection.md)).
The image is knot-sticky: it survives every beat within the knot and
clears on knot change.

## Describe (search) or name (exact)

<!-- snippet: recipe_media#describe_or_name -->
```ink
=== trailhead ===
# media: a mountain trail at dawn
# speaker: ranger
# max_exchanges: 0
# beat: Point up the trail and set the pace for the climb.
...
-> ridge
```

`bench04` without an extension is a *description* — add `.jpg` to force the
exact file.

## Scope the search to a folder

<!-- snippet: recipe_media#scoped_search -->
```ink
=== ridge ===
# media_from: vistas
# media: wind over a knife-edge ridge
The ridge drops away on both sides.
...
-> storm_shelter
```

Story-relative subfolders only — absolute paths are rejected (`bad-path`).
The folder is taken literally from the story folder: `vistas` is
`<your story>/vistas/`; if you keep images under `media/vistas/`, write
`# media_from: media/vistas`.

## Keep a backdrop across knots

`# media_persistent: true` is a mode toggle and must be set in (or before)
the knot whose image you keep — the clear runs as the next knot is entered,
before its tags are read:

<!-- snippet: recipe_media#persistent_backdrop -->
```ink
=== storm_shelter ===
# media_persistent: true
# media: a stone shelter in driving rain
# speaker: ranger
# max_exchanges: 0
# beat: Wave the player inside out of the rain.
...
-> fireside

=== fireside ===
The rain still streaks the one window while the fire catches.
...
-> morning
```

## Match the image to the moment — `# shot:`

One-shot swap from the speaker's current image folder, matched against
per-image captions. Bare `# shot:` matches the character's just-generated
line; a hint matches your intent:

<!-- snippet: recipe_media#shot_matching -->
```ink
=== morning ===
# media_persistent: false
# speaker: ranger
# max_exchanges: 0
# shot: relieved, first light after the storm
# beat: Step outside into the clear morning and take stock.
...
-> END
```

**See also:** [`# media:`](../reference/tags/media.md),
[media options](../reference/tags/media-options.md),
[`# shot:`](../reference/tags/shot.md),
[cycling functions](../reference/functions/media-cycle.md).
