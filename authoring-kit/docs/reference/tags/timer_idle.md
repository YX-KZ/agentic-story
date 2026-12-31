<!-- keywords: player idle too long, silence timer, prompt after no input -->

# `# timer_idle:`

Silence clock: diverts after a quiet spell (a length preset — the player's range — or N seconds). Resets to full when the player types in the input or while the character is generating/revealing a reply; pauses (holds its value) in hidden-UI mode; ignores wheel aiming, mouse moves, and taps. Stitch-scoped by default (timer_scope overrides); honors all timer_* appearance tags and state controls.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `N -> knot_name`
- **Expands `$var$`:** yes

**Related:** [`# timer:`](timer.md), [`bad-timer-idle-value`](../../diagnostics/bad-timer-idle-value.md)

**Showcase example:** `stories/_showcase/wings/dialogue.ink`
