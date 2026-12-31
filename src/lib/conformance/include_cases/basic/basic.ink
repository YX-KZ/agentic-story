// INCLUDE case (frozen, see ../expected.json): a story that loads. The escape
// case next door tries to reach parts/scene.ink from outside this folder.
VAR _agentic_ink_schema = "2.0"

INCLUDE parts/vars.ink
INCLUDE parts/scene.ink

-> scene

=== ending ===
Counted {visits}.
-> END
