<!-- keywords: monologue-plan-overflow, checker diagnostic, lint rule -->

# `monologue-plan-overflow`

The outline needs more statements than # max_statements: allows.

Every verbatim mark takes one statement, every `[statements: N]` pin takes N, and every other mark needs at least one. When that sum exceeds `# max_statements:`, the runtime grows the count so the whole outline plays. Raise the count or trim the outline so the authored number is the real one.
