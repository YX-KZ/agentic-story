<!-- keywords: story-stat-text-arith, checker diagnostic, lint rule -->

# `story-stat-text-arith`

A text STORY_STAT cannot be incremented.

Stats declared with a quoted default hold text: `.inc`/arithmetic identities do nothing. Use `~ STORY_STAT.set("name", value)` to store and `.set("name", "")` to clear.
