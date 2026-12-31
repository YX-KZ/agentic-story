<!-- keywords: password ends the speech, goal during a monologue, stop the monologue when the player says the thing -->

# `# on_goal:`

Monologue: divert taken when a player interjection is judged to meet the beat's # goal: (the judge runs before the # on_interrupt: lane). Without # goal: it never fires.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `-> knot_name`
- **Expands `$var$`:** no

**Related:** [`# goal:`](goal.md), [`# on_interrupt:`](on_interrupt.md), [`# max_interrupts:`](max_interrupts.md), [`on-goal-without-goal`](../../diagnostics/on-goal-without-goal.md)
