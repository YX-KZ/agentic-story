<!-- keywords: conversation or monologue, dialogue mode, character talks to themselves, long speech -->

# `# type:`

Dialogue mode for the scene (conversation rendering is frozen; alternatives ship as explicit opt-in).

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** one of `conversation` · `monologue`
- **Expands `$var$`:** no

**Pitfalls**

- `# type: monologue` is knot-scoped — declare it in every knot that monologues; the next knot is a conversation again.
- Choices right after a monologue's tags (no `...`) are breakout buttons, on screen for the whole speech; a pick ends it on the spot. Add `+ []` so the speech can end on its own. Choices after a `...` appear only once the speech is over.

**Related:** [`# speaker:`](speaker.md), [`# max_statements:`](max_statements.md), [`# mark:`](mark.md)

**Showcase example:** `stories/_showcase/wings/conversation.ink`, `stories/_showcase/wings/monologue.ink`
