<!-- keywords: how many replies before choices, limit conversation length, speak once then stop, character says one line -->

# `# max_exchanges:`

Exchanges before choices appear; 0 = speak once then stop.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** `N | infinite`
- **Expands `$var$`:** no

**Pitfalls**

- Use `# max_exchanges: 0` on any beat that should speak once then stop — before choices or diverts.
- Unset, a beat is a 3-exchange conversation. A `...` after a conversation beat never cancels it: the player talks, Continue moves on any time, and the pause waits for a tap once the replies run out.

**Related:** [`# show_choices:`](show_choices.md), [`# after_exchanges:`](after_exchanges.md), [`# exchanges_aware:`](exchanges_aware.md), [`Scenes, beats, and conversations`](../concepts/dialogue-scenes.md)

**Showcase example:** `stories/_showcase/_showcase.ink`
