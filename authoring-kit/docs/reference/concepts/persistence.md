<!-- keywords: what survives between sessions, save data, persistent variables, story stat counters -->

# What persists between sessions

Plain `VAR`s reset to their declared default every session. Exactly four
things survive a restart:

| To remember… | Use |
|---|---|
| Relationship / custom character stats | [`# stat:`](../tags/stat.md) — written to the character, forever |
| What a character has seen and been told | [the memory system](memory-system.md) — automatic |
| Story-scoped counters and achievements | `STORY_STAT name = 0` + `.increment` / `.add` / `.unlock` / `.has` |
| A string the story asked for (a name, a fear) | `STORY_STAT name = ""` (quoted default = persistent text; write with `.set`) |

Design with this list in mind: "has the player been here before" is a
`STORY_STAT`; "does the guard like me" is a character stat; "what did I
tell the guard" is memory. Anything else starts fresh each session.

`STORY_STAT` operations: bare read in conditionals
(`{ STORY_STAT.wins > 0: ... }`), `~ STORY_STAT.increment("wins")`,
`~ STORY_STAT.set("nickname", value)` (text stats; `.set(name, "")`
clears), `STORY_STAT.has("achievement")`, and `$STORY_STAT.name$` inside
prose tags. The built-ins `times_played`, `times_died`, and
`times_completed` are app-driven — the app bumps them itself (session
start, [`# death:`](../tags/death.md), and a clean `-> END`). Read them,
never increment them; for a counter you control, declare your own.

The full worked example is the
[custom-stats recipe](../../recipes/custom-stats.md).
