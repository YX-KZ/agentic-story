// 1.10 conformance fixture (media_video) — every future release keeps this
// story AND src/lib/conformance/mediaVideo.test.ts green UNMODIFIED. Extend
// coverage by adding new fixtures, never by editing this one or the frozen
// conformance_media_test.
//
// Locks: the ~ media_video(source) programmer door — it binds, receives its
// argument (literal and computed), sees the # media_* options set before it on
// the call's step, and those per-beat options are gone on the next step.

VAR _title = "Conformance: Media Video"
VAR _agentic_ink_schema = "1.10"
VAR clip_query = "rain on a window"

-> counted_loop

=== counted_loop ===
# media_loop: 3
~ media_video("a short looping clip")
A short clip plays three times.
...
-> computed_source

=== computed_source ===
~ media_video(clip_query)
The computed query reaches the video door.
...
-> video_done

=== video_done ===
The video wing closes.
-> END
