// 1.9 conformance fixture (media effect lists) — every future release keeps
// this story AND src/lib/conformance/media_effect.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the # media_effect: list grammar — several effects separated by
// spaces or commas, each with an optional strength in parentheses — and the
// 1.0 single-name form rendering unchanged beside it. The companion
// conformance_media_test fixture (1.0) already pins the bare `sepia` form.

VAR _title = "Conformance: Media Effects"
VAR _agentic_ink_schema = "1.9"

-> flashback

=== flashback ===
# media: old_photo.jpg
# media_effect: grayscale blur(1px)
# media_transition: fade
A black-and-white memory, slightly soft.
...
-> graded

=== graded ===
# media: old_photo.jpg
# media_effect: sepia(0.5), contrast(120%)
A comma list with explicit strengths.
...
-> plain

=== plain ===
# media: new_photo.jpg
# media_effect: blur
The 1.0 bare name keeps its built-in strength.
...
-> effects_done

=== effects_done ===
The effect list grammar is frozen.
-> END
