// 1.0 conformance fixture (text styles) — every future release keeps this
// story AND src/lib/conformance/styles.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the STYLES declaration block (stripped by the preprocessor, exposed
// via getTextStyles()) and the built-in inline markup voices — !!yell!!,
// ((whisper)), [[key term]], @custom@…@@ — surviving compilation as literal
// text for the display layer.

/*
STYLES:
  archive_whisper:
    color: 88ccff
    italic: true
*/

VAR _title = "Conformance: Text Styles"
VAR _agentic_ink_schema = "1.0"

-> reading_room

=== reading_room ===
!!KEEP OUT!! reads the sign above the door.
((quiet now)) murmurs the archivist.
The [[Codex]] rests under glass.
@archive_whisper@Do not touch it.@@
...
-> closing

=== closing ===
The reading room closes at dusk.
Lamps dim one by one.
-> END
