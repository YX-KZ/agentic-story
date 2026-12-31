// Conformance fixture (Agentic Ink 2.0) — additive to the frozen suites.
// Locks multi-file stories: the main file INCLUDEs other .ink files from its
// own folder, and the story plays as one.
//
//   conformance_include_test.ink   the main file: metadata, INCLUDE lines, start
//   parts/state.ink                declarations only (no knot)
//   parts/first_room.ink           a declaration above its first knot, then a knot
//   parts/second_room.ink          a knot with a stitch
//   helpers.ink                    functions, in a file at the story root
//
// What is locked (src/lib/conformance/include.test.ts):
// - knots, stitches, functions, VAR, CONST and LIST in included files are global
// - an INCLUDE may be indented and may carry a trailing comment
// - an INCLUDE inside a comment is not an INCLUDE
// - an error or a lint finding in an included file names that file and its line
//
// Every future release keeps this story AND its test green UNMODIFIED. Extend
// coverage by adding new fixtures, never by editing this one.

VAR _title = "Conformance: INCLUDE"
VAR _agentic_ink_schema = "2.0"

// A commented-out line is ignored: INCLUDE parts/nowhere.ink
/* So is one inside a block comment:
INCLUDE parts/also_nowhere.ink
*/
INCLUDE parts/state.ink
INCLUDE parts/first_room.ink
    INCLUDE parts/second_room.ink   // indented, with a trailing comment
INCLUDE helpers.ink

VAR main_flag = true

-> opening

=== opening ===
The main file opens. The score starts at {score}.
-> first_room

=== ending ===
{passed(score): Both rooms counted.|A room was missed.} Final score: {score}.
-> END
