<!-- keywords: flashback without memory, cutscene characters should not remember, tutorial scene not stored, fake dialogue becomes real memory, what can characters recall, limit memory to this story, cross story memories, scene not saved to memory, recall works but nothing stored, new chapter boundary, playthrough boundary marker -->

# memory scope

**Showcase example:** `stories/_showcase/wings/conversation.ink`, `stories/_showcase/_showcase.ink`

## `# no_memory:`

Skip memory storage AND retrieval (cutscenes/flashbacks) ≡ memory_scope: none + memory_store: off.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

**Pitfalls**

- Without this, fake dialogue in flashbacks/tutorials becomes REAL character memory.
- It covers every spoken line written in the knot — generated beats, authored lines in quotes, every monologue statement, the player's replies and choices.

**Related:** [`# memory_scope:`](memory-scope.md), [`# memory_store:`](memory-scope.md), [`The memory system`](../concepts/memory-system.md), [`Play a flashback or tutorial that characters must not remember`](../../recipes/flashback-without-memory.md)

## `# memory_scope:`

Scene override of recall scope (default: _memory_scope VAR, else open).

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** one of `open` · `horizon` · `story` · `story_open` · `none`
- **Expands `$var$`:** no

**Related:** [`# no_memory:`](memory-scope.md), [`# memory_recall:`](memory_recall.md), [`The memory system`](../concepts/memory-system.md)

## `# memory_store:`

Scene is not stored to memory; recall still works.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** one of `off`
- **Expands `$var$`:** no

**Related:** [`# no_memory:`](memory-scope.md), [`# memory_scope:`](memory-scope.md)

## `# memory_horizon:`

Write a playthrough-boundary signpost to all memory stores (fires once; place on a terminal knot).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`# memory_scope:`](memory-scope.md), [`The memory system`](../concepts/memory-system.md)
