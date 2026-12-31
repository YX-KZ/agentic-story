<!-- keywords: mark-bracket-syntax, checker diagnostic, lint rule -->

# `mark-bracket-syntax`

The trailing [...] on this mark is not a valid override block, so it stays in the text.

A mark's overrides ride in a TRAILING `[key: value, …]` with the keys `words` (soft words per statement), `statements` (pin this mark's share) and `hold` (seconds before its first statement). Anything else in a trailing bracket — a typo'd key, a non-number — is left in the mark text and reaches the LLM as words. Fix the block or drop it.
