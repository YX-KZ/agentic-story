<!-- keywords: monologue length, statements per beat, how many lines in a speech -->

# `# max_statements:`

Monologue: total statements for the beat (default 5; capped at 30). With # mark: lines and no tag, one statement per mark. Marks share the count: verbatim marks take exactly one, pinned marks ([statements: N]) take N, the rest is spread evenly with extras going to earlier marks.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** integer, min 1, max 30
- **Expands `$var$`:** no

**Pitfalls**

- With `# mark:` lines and no `# max_statements:`, each mark gets one statement — set the count to let marks span several.

**Related:** [`# type:`](type.md), [`# mark:`](mark.md), [`# words:`](words.md), [`monologue-plan-overflow`](../../diagnostics/monologue-plan-overflow.md)
