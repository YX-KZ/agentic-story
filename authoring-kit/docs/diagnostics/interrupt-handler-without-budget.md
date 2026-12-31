<!-- keywords: interrupt-handler-without-budget, checker diagnostic, lint rule -->

# `interrupt-handler-without-budget`

# on_interrupt: can never fire without a # max_interrupts: budget.

The Interject box is hidden by default. `# max_interrupts: N` (N > 0) on the monologue's knot shows it and allows N interjections; each one runs the `# on_interrupt:` lane. Without the budget the handler is dead text.
