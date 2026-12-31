<!-- keywords: branch on typed text, understand what the player wants, intent routing, classify the answer -->

# Branch the story based on what the player types

The player types anything; a classifier routes it to the right scene. Two
knots: a **parked hub** that captures the line, and a **contentless router**
that classifies it.

## 1. The parked hub

`# input_var:` captures the typed line; `# after_exchanges: 1` hard-cuts to
the router the moment it lands — the routed destination's beat becomes the
response. No `...` pause here, ever — it would ride through the router with
an empty capture:

<!-- snippet: recipe_decide_routing#parked_hub -->
```ink
=== bar_hub ===
# speaker: innkeeper
# max_exchanges: 12
# after_exchanges: 1 -> route_request
# show_choices: always
# input_var: said
# beat: Answer whatever the guest just said, then ask what they need.

+ [Just a room, please] -> book_room
```

## 2. The router

`# decide:` classifies `$said$` against the `# option:` lines and jumps to
the winner's divert. Make ordinary conversation an **explicit** `chat`
option looping back to the hub (the hub's beat answers them and re-asks in
one line); the trailing divert is failure safety only:

<!-- snippet: recipe_decide_routing#decide_router -->
```ink
=== route_request ===
# decide: $said$
# option: room, asks for a room or a bed -> book_room
# option: meal, asks for food or drink -> serve_meal
# option: chat, asks a question, comments, jokes, or talks -> bar_hub
-> bar_hub
```

Rules that keep this reliable:

- Read the optional `# decide_var:` result only in a knot the router
  diverts to — same-knot reads see the previous value.
- Gate an option with Ink logic by pointing its divert at a tiny logic knot
  that checks and re-routes.

**See also:** [`# decide:`](../reference/tags/decide.md),
[`# input_var:`](../reference/tags/input_var.md),
[diagnostics/decide-var-same-knot](../diagnostics/decide-var-same-knot.md).
