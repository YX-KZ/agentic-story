<!-- keywords: infinite-conversation-no-exit, checker diagnostic, lint rule -->

# `infinite-conversation-no-exit`

`# max_exchanges: infinite` with no way out of the conversation.

An unlimited conversation needs an exit the player can take: a `...` after the beat (it adds a Continue control), a choice in the knot (with `# show_choices: always`), an `# after_exchanges:` cut, or a timer. Without one the player can talk forever and the story never moves on.
