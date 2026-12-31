<!-- keywords: new story, outline, structure first, skeleton, stub, open ended chat, interrogate a character, debrief, free conversation -->

# Sketch an open-ended chat before writing dialogue

**Structure first, dialogue second.** An open chat looks like one scene,
but it still has structure: what the player can steer toward, how they
leave, and what happens on the way out. Lay that out with placeholder
text, play it, then add the dialogue. The structure pass uses the same
conventions as every shape: one knot per scene, `STUB:` lines instead of
dialogue, `[Go to: knot]` choices, and no `# beat:` yet. See the
[linear shape](shape-linear.md) for why.

## One way this shape can look

The chat knot is the hub. Topic choices are `*` (asked once), and the `+`
exit is always there, so the hub can never run dry:

<!-- snippet: recipe_shape_open_chat#chat_hub -->
```ink
=== chat ===
STUB: chat — open conversation. Later this becomes a beat with max_exchanges: infinite so the player can type anything.
* [Go to: topic_past] -> topic_past
* [Go to: topic_opinion] -> topic_opinion
+ [Go to: farewell] -> farewell
```

Topics loop back to the chat:

<!-- snippet: recipe_shape_open_chat#topics -->
```ink
=== topic_past ===
STUB: topic_past — the player asks what the character remembers. Back to the chat.
-> chat

=== topic_opinion ===
STUB: topic_opinion — the player asks what the character thinks of them. Back to the chat.
-> chat

=== farewell ===
STUB: farewell — the character says goodbye.
-> END
```

This is an example, not a template. Some chats have no topic buttons at all,
only a chat and a way out.

## Play it, then add the dialogue

1. Run the checker. A structure pass passes `--strict`; the report ends
   with how many `STUB:` lines remain (not an error).
2. Play it in the app. Can the player always leave? Does every topic come
   back to the chat?
3. Add the dialogue. The chat knot becomes a conversation that stays open:
   `# max_exchanges: infinite` plus `# show_choices: always`, so the
   buttons stay visible while the player types (see
   [chat then choices](chat-then-choices.md)). Topic knots become focused
   beats. To make the character bring up past stories, see
   [memorable moment](memorable-moment.md).

**Finished example of this shape:** `stories/_debrief/`, where you pick any
character and ask them how you did. Folders starting with `_` are samples
that ship with the app. Copy one to a new folder name (no `_`) before
editing, because samples are refreshed when the app is updated.

**See also:** [revisitable hub](revisitable-hub.md),
[game with rounds](shape-rounds.md).
