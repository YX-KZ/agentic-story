<!-- keywords: capture typed input, ask the player a question and store the answer, save what the player types, ask for a name, text input into variable -->

# `# input_var:`

Ink VAR that also receives the player's next typed input in this scene (raw text; one capture per tag) — branch on it or feed it to $var$-expandable tags.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Pitfalls**

- Captures RAW text, one capture per tag — branch on it or feed it to $var$-expandable tags.

**Related:** [`_player_name`](../variables/_player_name.md), [`# decide:`](decide.md), [`What persists between sessions`](../concepts/persistence.md), [`Ask the player their name, store it, and have characters remember it`](../../recipes/capture-player-name.md)

**Showcase example:** `stories/_showcase/wings/memory.ink`
