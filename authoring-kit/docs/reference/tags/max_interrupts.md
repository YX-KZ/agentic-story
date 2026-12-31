<!-- keywords: let the player interrupt, interject during a speech, interrupt budget, cut in -->

# `# max_interrupts:`

Monologue: how many times the player may interject (default 0 — no Interject box at all). Each interjection runs the # on_interrupt: lane; spent budget hides the box again.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** integer, min 0
- **Expands `$var$`:** no

**Pitfalls**

- Default is 0 — no Interject box. Set `# max_interrupts: N` on the knot to allow interjections.

**Related:** [`# on_interrupt:`](on_interrupt.md), [`# type:`](type.md), [`interrupt-handler-without-budget`](../../diagnostics/interrupt-handler-without-budget.md)

**Showcase example:** `stories/_showcase/wings/monologue.ink`
