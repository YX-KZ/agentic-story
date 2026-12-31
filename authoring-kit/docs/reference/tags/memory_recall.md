<!-- keywords: character brings up a past event, recall a memory in dialogue, remember last session, greet returning player with a memory -->

# `# memory_recall:`

Pull a big memory into this beat: reserved values 'event' (the single latest authored # memory_event: note, pinned VERBATIM next to the scene direction), 'outcome' (latest ending/summary, compacted into character voice), 'random' (one random salient memory); anything else is a semantic query that only salient frames can anchor (scope limited by # memory_scope: — story = this story, open = any story).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# memory_event:`](memory_event.md), [`# memory_scope:`](memory-scope.md), [`The memory system`](../concepts/memory-system.md), [`Mark a big moment so characters bring it up in later sessions`](../../recipes/memorable-moment.md)

**Showcase example:** `stories/_showcase/_showcase.ink`
