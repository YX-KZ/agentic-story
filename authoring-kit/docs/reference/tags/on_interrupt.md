<!-- keywords: what happens when the player interrupts, branch on an interjection, interrogation, respond to an interruption and continue, classify an outburst -->

# `# on_interrupt:`

Monologue: what a player interjection does (needs # max_interrupts: > 0). `decide` classifies the interjection against this beat's # option: lines and takes the winning option's divert; no verdict → the character acknowledges and the speech resumes (never a soft lock). `-> knot` leaves the monologue unconditionally. A double-quoted value is printed as the reply with no LLM call. Any other text directs the generated acknowledgment. Absent → a brief in-character acknowledgment, then the speech resumes.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `decide  — or —  -> knot  — or —  "verbatim reply"  — or —  direction for the reply`
- **Expands `$var$`:** yes

**Pitfalls**

- `decide` classifies against this knot's `# option:` lines; no verdict resumes the speech — a separate `# decide:` knot cannot return to a monologue.

**Related:** [`# max_interrupts:`](max_interrupts.md), [`# option:`](decide.md), [`# input_var:`](input_var.md), [`# on_goal:`](on_goal.md), [`# decide:`](decide.md), [`interrupt-decide-without-options`](../../diagnostics/interrupt-decide-without-options.md), [`monologue-divert-unknown-knot`](../../diagnostics/monologue-divert-unknown-knot.md), [`Write a monologue that hits your points, with pacing and interruptions`](../../recipes/planned-monologue.md)

**Showcase example:** `stories/_showcase/wings/monologue.ink`
