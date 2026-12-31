<!-- keywords: monologue-divert-unknown-knot, checker diagnostic, lint rule -->

# `monologue-divert-unknown-knot`

The exit divert names a knot that does not exist in this file.

`# on_goal: -> knot` and `# on_interrupt: -> knot` are taken at runtime with no compile-time check from Ink (they are tag values, not Ink diverts). A misspelled target is a dead exit: the interjection is consumed and nothing happens. Name an existing knot or stitch.
