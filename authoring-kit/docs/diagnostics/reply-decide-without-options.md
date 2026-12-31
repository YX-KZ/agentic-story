<!-- keywords: reply-decide-without-options, checker diagnostic, lint rule -->

# `reply-decide-without-options`

# on_reply: decide has no goals to listen for.

`# on_reply: decide` checks each line the player sends against the `# option:` lines on the SAME beat. With none, every line gets the ordinary reply and the tag does nothing. Add one `# option: label, what the player does -> stitch` per goal, next to the `# on_reply:` tag (options in another stitch do not count — the tags ride with their own beat).
