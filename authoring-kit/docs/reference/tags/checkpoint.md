<!-- keywords: chapter checkpoint save, save point the player can return to, chapter select, resume from a chapter, checkpoint before a boss -->

# `# checkpoint:`

Silently write/overwrite this story's checkpoint save slot at the first settle at/after this segment. Value = the checkpoint's label (chapter name), shown in the Continue dialog (chapter select), the Save/Load dialog, and the death screen. The label slugs to the slot name, so the same label always overwrites the same slot; keep labels unique per story. NOT $var$-expanded. The snapshot records the cast that reached it.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Pitfalls**

- The label's slug IS the slot identity — the same label always overwrites the same slot, whichever character's run reaches it. Keep labels unique per story.
- Labels are NOT $var$-expanded (a per-cast label would fork the checkpoint).

**Related:** [`# death:`](death.md), [`checkpoint-empty-label`](../../diagnostics/checkpoint-empty-label.md), [`checkpoint-duplicate-label`](../../diagnostics/checkpoint-duplicate-label.md), [`checkpoint-in-death-knot`](../../diagnostics/checkpoint-in-death-knot.md)
