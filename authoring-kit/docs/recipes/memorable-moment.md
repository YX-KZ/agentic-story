<!-- keywords: remember this victory, bring up past events, memorable scene, callback to earlier, returning player greeting -->

# Mark a big moment so characters bring it up in later sessions

Characters store every conversation automatically, but the *strong*
memories — the ones a character opens with next session — are authored.
Stamp them with `# memory_event:` at climaxes, and pull them back with
`# memory_recall:` when the player returns.

## 1. Branch on whether there is history

Declare `VAR <slot>_memory_count = 0` and the engine fills it at load
(0 for a brand-new player):

<!-- snippet: recipe_memorable_moment#branch_on_history -->
```ink
=== arrival ===
{ champion_memory_count > 0: -> reunion }
-> first_meeting
```

## 2. The reunion scene

`# memory_recall: event` fetches your latest authored memory verbatim; the
beat directs the performance — tell the character to make the memory the
centerpiece, and to handle having none:

<!-- snippet: recipe_memorable_moment#reunion -->
```ink
=== reunion ===
# speaker: champion
# memory_recall: event
# max_exchanges: 0
# beat: Bring up what you remember this fighter doing here before — make the memory the centerpiece and quote what you remember.
...
-> trial
```

## 3. Stamp the moment when it happens

Third person, your words, `$var$` allowed. Reserve it for victories,
endings, betrayals — stamp everything and reunions become grocery lists:

<!-- snippet: recipe_memorable_moment#stamp_the_moment -->
```ink
=== trial ===
# speaker: champion
# max_exchanges: 0
# memory_event: The player faced $trial_name$ and finished it standing.
# beat: Call the trial complete and salute the fighter.
...
-> END
```

Everyone in the scene's `# room:` stores the event — characters who were
not present will never mention it.

**See also:** [`# memory_event:`](../reference/tags/memory_event.md),
[`# memory_recall:`](../reference/tags/memory_recall.md),
[`# room:`](../reference/tags/room.md),
[the memory system](../reference/concepts/memory-system.md).
