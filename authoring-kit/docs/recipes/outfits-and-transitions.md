<!-- keywords: change clothes, outfit switch, costume change, appearance stages -->

# Give a character outfits and switch between them

Outfits live in the character's TOML file (folders of images per outfit);
the story switches them by name or description. Characters start un-worn;
two values are reserved: `default` (their declared default outfit) and
`none` (back to un-worn).

## Say what the part needs

A story never *blocks* a character (outfit tags skip gracefully on one
without outfits), but it can tell the launcher what the part needs. The
player's characters that have it sort to the top of the picker; the rest
are badged "Missing: …" and can still be picked. `cast: player` puts the
slot under **Your cast**, open for the player's own characters:

<!-- snippet: recipe_outfits#cast_requirements -->
```ink
/*
CHARACTERS:
  performer:
    description: A quick-change stage performer.
    tags: theatrical, precise
    cast: player
    requires: staged_outfit, transitions
*/
```

`requires:` takes `outfit`, `staged_outfit` (a series of 2+ stages), or
`transitions` (transition images too); each includes the ones before it.
Add `min_stages: 3` when the story needs at least three stages. See
[`/* CHARACTERS: */`](../reference/blocks/characters.md) for `cast:` and
`secret:`.

## Wear an outfit

<!-- snippet: recipe_outfits#wear_an_outfit -->
```ink
=== dressing_room ===
# speaker: performer
# outfit: velvet stage costume
# max_exchanges: 0
# beat: Check the mirror and declare yourself ready for the first act.
...
-> act_one
```

## A quick-change transition knot

A knot tagged `# outfit_transition` advances the character's outfit
*series* one stage and plays transition footage — or, for a character
without that footage, is skipped entirely to its final divert. Three rules
(the checker enforces all): end with one plain `-> knot` line (that IS the
skip exit), keep it presentation-only (no `~` logic), give it real content:

<!-- snippet: recipe_outfits#transition_knot -->
```ink
=== quick_change ===
# speaker: performer
# outfit_transition
# max_exchanges: 0
# beat: Spin through the quick-change — react to the costume swap mid-motion.
...
-> act_two
```

## Shift the room's mood with a theme

Themes are declared in a `/* THEMES: */` block and switched by name:

<!-- snippet: recipe_outfits#theme_switch -->
```ink
=== act_two ===
# speaker: performer
# theme: midnight
# max_exchanges: 0
# beat: Play the darker second act to the hushed room.
...
-> curtain
```

## Back to plain clothes

<!-- snippet: recipe_outfits#unwear -->
```ink
=== curtain ===
# speaker: performer
# outfit: none
# max_exchanges: 0
# beat: Take the bow in plain clothes as the house lights rise.
...
-> END
```

**See also:** [outfit tags](../reference/tags/outfit.md),
[outfit requests](../reference/tags/outfit-request.md),
[`# theme:`](../reference/tags/theme.md),
[`/* THEMES: */`](../reference/blocks/themes.md).
