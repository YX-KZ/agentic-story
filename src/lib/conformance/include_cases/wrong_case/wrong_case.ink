// INCLUDE case (frozen, see ../expected.json): the names on disk are
// parts/Chapter.ink and parts/other.ink. A path must match exactly, including
// upper/lower case, on every OS: macOS and Windows would open these, Linux
// would not, and the story must behave the same everywhere.
VAR _agentic_ink_schema = "2.0"

INCLUDE parts/chapter.ink
INCLUDE Parts/other.ink

-> chapter_knot
