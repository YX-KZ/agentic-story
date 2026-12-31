// INCLUDE case (frozen, see ../expected.json): a file that isn't there, a
// folder that isn't there, and one file that is.
VAR _agentic_ink_schema = "2.0"

INCLUDE parts/nope.ink
INCLUDE nofolder/a.ink
INCLUDE parts/real.ink

-> real_knot
