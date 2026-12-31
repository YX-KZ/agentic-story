<!-- keywords: once-only-choice-loop, checker diagnostic, lint rule -->

# `once-only-choice-loop`

A revisitable knot's choices are all once-only `*` — a return visit runs dry and ends the story.

The knot is in a divert cycle (players can come back), but every choice uses `*`, which is consumed after one use. The second visit finds no content and the story ends. Use `+` for choices in hubs and menus that should reappear.
