<!-- keywords: conversation-pause-before-choices, checker diagnostic, lint rule -->

# `conversation-pause-before-choices`

A `...` sits between a conversation beat and its choices.

A `...` after a conversation beat lets the player talk first, then waits for Continue. But Ink only builds the buttons that follow one step past the pause, so they stay hidden for the whole conversation. When a scene has buttons, the buttons are the way forward — remove the `...` and let `# show_choices:` decide when they appear.
