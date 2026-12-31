<!-- keywords: game over screen, player death, failure state, kill the player, restart after dying, continue from last checkpoint, retry hint on the death screen, tip after dying -->

# death

## `# death:`

Game over: the knot's prose plays first, then the death screen shows at the END settle (the death knot must end with -> END). Value = the death message (empty = "You died."). Increments the permanent times_died STORY_STAT (story-wide + per-character run) immediately. The screen offers Continue-from-last-checkpoint (when one exists), Restart, and Quit; no completion is credited.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Pitfalls**

- The death knot must end with `-> END` — the screen shows at the END settle, after the knot's prose plays.
- times_died increments immediately and permanently (story-wide + per-character run), even if the player quits at the screen.

**Related:** [`# death_hint:`](death.md), [`# checkpoint:`](checkpoint.md), [`death-missing-end`](../../diagnostics/death-missing-end.md)

## `# death_hint:`

Optional retry hint shown under the # death: message on the death screen (e.g. "Try dodging left"). Same segment as # death:; ignored without it.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# death:`](death.md), [`death-hint-orphan`](../../diagnostics/death-hint-orphan.md)
