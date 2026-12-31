<!-- keywords: how many tries left, last chance, count the player's replies, character knows the clock is ticking, one more shot -->

# `# exchanges_aware:`

Tell the character, privately, how many tries the player has left in this conversation (from # max_exchanges: and # after_exchanges:), so the beat can make the count matter ("clock's ticking — one more shot"). The character only voices it when the beat says to. Ignored for infinite conversations.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

**Pitfalls**

- The character only hears the count — write the beat to say when it matters ("if they stall, tell them how many tries they have left"), or it stays silent.

**Related:** [`# max_exchanges:`](max_exchanges.md), [`# after_exchanges:`](after_exchanges.md), [`Scenes, beats, and conversations`](../concepts/dialogue-scenes.md)

**Showcase example:** `stories/_showcase/wings/gift_shop.ink`
