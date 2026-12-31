<!-- keywords: first scene, basic conversation, start a dialogue, hello world story, character talks to player -->

# Build a first conversation scene with a character

The smallest complete story: declare a cast, open with a one-line greeting,
then hold an open conversation. This is the skeleton every other recipe
builds on.

## 1. Declare the cast

The `/* CHARACTERS: */` block is the ONLY way to declare characters
(never `CHARACTER x = ...` lines):

<!-- snippet: recipe_first_scene#characters -->
```ink
/*
CHARACTERS:
  guide:
    description: A warm museum guide who loves first-time visitors.
    tags: friendly, welcoming
*/
```

## 2. A speak-once opening

`# beat:` directs one generated line; `# max_exchanges: 0` means "say it
once, take no replies"; the `...` pause makes it its own moment before the
divert (without it, the line flashes past):

<!-- snippet: recipe_first_scene#opening_scene -->
```ink
=== entrance ===
# speaker: guide
# max_exchanges: 0
# beat: Welcome the visitor warmly and point them toward the exhibit hall.
...
-> exhibit_hall
```

## 3. An open conversation

`# max_exchanges: 3` allows real back-and-forth; `# show_choices:
after_max` keeps the choice hidden until the chat winds down:

<!-- snippet: recipe_first_scene#conversation_scene -->
```ink
=== exhibit_hall ===
# speaker: guide
# max_exchanges: 3
# show_choices: after_max
# beat: Chat about the exhibits and answer whatever the visitor asks.

+ [Head for the exit] -> farewell
```

The `+` choice makes the scene hold instead of running dry — every
conversation knot needs a visible exit.

## Narration around the scene

The player can cast anyone as the guide, so narration names and refers to
the slot, never a person: `{guide.first_name} waves you over; you follow
{guide.him} inside.` reads "Mara waves you over; you follow her inside." or
"Reyes waves you over; you follow him inside." depending on who is cast
([names and pronouns](../reference/concepts/names-and-pronouns.md)).

**See also:** [scenes, beats, and conversations](../reference/concepts/dialogue-scenes.md),
[`# beat:`](../reference/tags/beat.md),
[`# max_exchanges:`](../reference/tags/max_exchanges.md),
[`/* CHARACTERS: */`](../reference/blocks/characters.md).
