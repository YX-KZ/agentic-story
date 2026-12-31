<!-- keywords: monologue outline, speech structure, talking points, say this exactly, verbatim line, scripted line in a speech, build up to a line -->

# `# mark:`

One mark the monologue must hit, in document order (theater: hit your marks). Repeatable — the lines accumulate for the beat and the speech covers them in sequence. A value wrapped in double quotes is printed verbatim as exactly one statement; the LLM writes into and out of it. Only a TRAILING [key: value, …] with the keys words / statements (pin this mark's share) / hold (seconds before this mark's first statement) is an override — any other bracket text, e.g. [[emphasis]], stays part of the mark.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `direction [words: N, statements: N, hold: N]  — or —  "verbatim line" [hold: N]`
- **Expands `$var$`:** yes

**Pitfalls**

- Only a TRAILING `[words: N, statements: N, hold: N]` is an override; a quoted value is printed verbatim as one statement.
- Marks need `# type: monologue` in the same knot — on a conversation beat they are ignored.

**Related:** [`# type:`](type.md), [`# max_statements:`](max_statements.md), [`# words:`](words.md), [`# gap:`](gap.md), [`# on_interrupt:`](on_interrupt.md), [`mark-without-monologue`](../../diagnostics/mark-without-monologue.md), [`mark-bracket-syntax`](../../diagnostics/mark-bracket-syntax.md), [`Write a monologue that hits your points, with pacing and interruptions`](../../recipes/planned-monologue.md)

**Showcase example:** `stories/_showcase/wings/monologue.ink`
