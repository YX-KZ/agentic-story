<!-- keywords: flashback, dream sequence, tutorial not remembered, cutscene memory off -->

# Play a flashback or tutorial that characters must not remember

By default every scene becomes real memory — a character who "speaks" in a
flashback would remember saying it. Three sticky tags control the two axes
(what gets stored; what can be recalled). All clear on knot change.

## Full suppression — `# no_memory:`

For flashbacks, dreams-from-nowhere, tutorials: nothing stored, nothing
recalled.

<!-- snippet: recipe_flashback#flashback -->
```ink
=== flashback ===
# no_memory: true
# speaker: narrator_elder
# max_exchanges: 0
# beat: Speak as your younger self on the night the village burned.
...
-> dream
```

## Store off, recall alive — `# memory_store: off`

For a dream that may *draw on* real memories but must leave no trace:

<!-- snippet: recipe_flashback#dream_store_off -->
```ink
=== dream ===
# memory_store: off
# speaker: narrator_elder
# max_exchanges: 0
# beat: Drift through a dream that may draw on real memories but must leave no trace of itself.
...
-> recap
```

## Scope the recall — `# memory_scope: story`

For a recap that must stay inside this fiction (no cross-story memories
bleeding in):

<!-- snippet: recipe_flashback#recap_story_scope -->
```ink
=== recap ===
# memory_scope: story
# speaker: narrator_elder
# max_exchanges: 0
# beat: Back in the present, recap what the vision showed — drawing only on this story's own events.
...
-> END
```

To exclude ONE character rather than the whole scene, leave them out of
`# room:` — the witness system already handles per-character exclusion.

**See also:** [`# no_memory:`](../reference/tags/memory-scope.md),
[`# room:`](../reference/tags/room.md),
[the memory system](../reference/concepts/memory-system.md).
