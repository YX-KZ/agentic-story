// INCLUDE case (frozen, see ../expected.json): b.ink and sub/c.ink are in the
// folder but nothing INCLUDEs them (a warning each). The story's own cast
// under characters/ is not a chapter and is not reported.
VAR _agentic_ink_schema = "2.0"

INCLUDE a.ink

-> a_knot
