// INCLUDE case (frozen, see ../expected.json): an INCLUDE below the first
// knot. The compiler would parse the file and then drop it without a word;
// here it is an error. A story line that starts with the word is caught the
// same way, because the compiler reads it as an INCLUDE too.
VAR _agentic_ink_schema = "2.0"

INCLUDE parts/a.ink

-> start

=== start ===
The story starts.
INCLUDE parts/b.ink
INCLUDE me in the next round.
-> a_knot
