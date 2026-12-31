<!-- keywords: who is present in the scene, characters in the room, who witnesses this scene -->

# `# room:`

Characters present in the scene; tokens may come from $var$s, empties dropped.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** comma-separated list (tokens trimmed, empties dropped)
- **Expands `$var$`:** yes

**Pitfalls**

- Everyone in `# room:` WITNESSES the scene — their memory stores record it.

**Related:** [`# speaker:`](speaker.md), [`# interjections:`](interjections.md), [`The memory system`](../concepts/memory-system.md)

**Showcase example:** `stories/_showcase/_showcase.ink`
