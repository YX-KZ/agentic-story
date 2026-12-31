// INCLUDE case (frozen, see ../expected.json): the same file twice, and a
// path that differs from an earlier one only by upper/lower case.
VAR _agentic_ink_schema = "2.0"

INCLUDE parts/a.ink
INCLUDE parts/a.ink
INCLUDE Parts/a.ink

-> a_knot
