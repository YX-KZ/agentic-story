// INCLUDE case (frozen, see ../expected.json): the escape attempt. The target
// exists and is a valid .ink file in the story folder next door, so the only
// thing that can refuse it is the rule that a story stays in its own folder.
VAR _agentic_ink_schema = "2.0"

INCLUDE ../basic/parts/scene.ink

-> scene

=== ending ===
Never reached.
-> END
