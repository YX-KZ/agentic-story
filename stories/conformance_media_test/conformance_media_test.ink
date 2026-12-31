// 1.0 conformance fixture (media selection & options) — every future release
// keeps this story AND src/lib/conformance/media.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the # media: selector (with $var$ expansion), all eleven media_*
// companion options and their grammars, the per-beat media_next / media_prev
// cycle directives, and # sfx:.

VAR _title = "Conformance: Media"
VAR _agentic_ink_schema = "1.0"

VAR subject = "sunset"

-> gallery

=== gallery ===
# media: a $subject$ over the water
# media_transition: fade
# media_effect: sepia
# media_threshold: 0.25
# media_not: night, indoor
# media_from: story
# media_type: photo
# media_fit: cover
# sfx: waves.mp3
The gallery shows a matching image.
...
-> cycling

=== cycling ===
# media_next
The playlist advanced one step.
...
# media_prev
And back again.
...
-> reel

=== reel ===
# media: intro.mp4
# media_loop: true
# media_start: 0:05
# media_end: 0:12
# media_persistent: true
A video segment plays on a loop.
...
-> gallery_done

=== gallery_done ===
The media wing closes.
All eleven companion options are frozen grammar.
-> END
