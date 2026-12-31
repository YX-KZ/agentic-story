<!-- keywords: open conversation with goals, listen for what the player says, multiple goals in one conversation, react when the player compliments or insults, intent triggers a scene, director controls a free conversation, answer questions about items, lore on demand, reveal information when the player asks, keep facts out of the prompt until needed -->

# `# on_reply:`

Conversation: classify every line the player sends against this beat's # option: lines BEFORE the character answers. Each # option: is a goal the story is listening for. A winning option with `-> stitch` plays that stitch as the answer (its stats, media and beat); when the stitch diverts back to the conversation's own stitch the conversation RESUMES — no new opening line, the reply count carries on — so the player feels one continuous talk. A target in another knot leaves the conversation. A line that meets no goal (or an option with no divert) gets the character's ordinary reply.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** one of `decide`
- **Expands `$var$`:** no

**Pitfalls**

- A goal's stitch must be in the SAME knot and divert back to the conversation's own stitch to resume it. A target in another knot ends the conversation.
- No `...` between the stitch's beat and its divert back — a `...` asks for a tap and clears the text box.
- A line that meets no goal already gets the ordinary reply; a catch-all option is optional (an option with no `-> target` is one).
- A stitch that returns without a beat (a visit-count guard like `{ praised > 1: -> chat }`) leaves the line to the ordinary reply — that is how a reaction becomes once-only.
- To keep what a stitch revealed available for follow-up questions, have it set a VAR that the conversation's `# beat:` includes as `$var$`.
- Only lines said to the scripted `# speaker:` are judged — a line addressed to another character in the room is not.

**Related:** [`# option:`](decide.md), [`# max_exchanges:`](max_exchanges.md), [`# after_exchanges:`](after_exchanges.md), [`# goal:`](goal.md), [`# decide:`](decide.md), [`reply-decide-without-options`](../../diagnostics/reply-decide-without-options.md), [`reply-goal-unknown-target`](../../diagnostics/reply-goal-unknown-target.md), [`reply-decide-without-conversation`](../../diagnostics/reply-decide-without-conversation.md), [`Run an open conversation that listens for goals`](../../recipes/conversation-goals.md), [`Scenes, beats, and conversations`](../concepts/dialogue-scenes.md)

**Showcase example:** `stories/_showcase/wings/conversation.ink`
