<!-- keywords: story-stat-hardcoded-text, checker diagnostic, lint rule -->

# `story-stat-hardcoded-text`

A built-in numeric counter was re-declared with a text default.

`times_played`, `times_died`, and `times_completed` are built-in numeric counters; shadowing one with a string default is confusing and won't do what either declaration promises. Pick another name for your text stat.
