<!-- keywords: reply-decide-without-conversation, checker diagnostic, lint rule -->

# `reply-decide-without-conversation`

# on_reply: decide is on a beat the player never answers.

Goals are judged on the lines a player sends in a conversation. A speak-once beat (`# max_exchanges: 0`) takes no lines, so no goal can ever be met: give the beat a reply budget (`# max_exchanges: 5`) or move the tag to the conversation beat. In a monologue the player interjects instead — use `# max_interrupts:` with `# on_interrupt: decide`.
