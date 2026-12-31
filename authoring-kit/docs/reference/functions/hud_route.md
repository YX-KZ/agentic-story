<!-- keywords: hud action jump, route hud to knot, leave a loop from a button -->

# `hud_route(target)`

Route a sandboxed HUD action knot's outcome back into the story at a named knot.

- **Call as:** `~ hud_route(target)`

**Pitfalls**

- Follow it with `-> DONE`: the move happens after the action finishes. Never `->->` (a press is not a tunnel call) or a plain `-> knot`.
- Pass the bare knot name — `hud_route("track_exit")`, not `"-> track_exit"`. If an action calls it twice, the first call wins.

**Related:** [`# hud_action:`](../tags/hud.md), [`HUD buttons: how an action knot ends`](../concepts/hud-buttons.md)

**Showcase example:** `stories/_showcase/wings/hud.ink`
