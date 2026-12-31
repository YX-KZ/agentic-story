// 1.11 conformance fixture (timing $var$) — every future release keeps this
// story AND src/lib/conformance/timingVars.test.ts green UNMODIFIED. Extend
// coverage by adding new fixtures, never by editing this one or the frozen
// conformance_metronome_test / conformance_timer_test /
// conformance_timer_idle_test.
//
// Locks: the six timing tags (# timer:, # timer_idle:, # timer_duration:,
// # metronome_bpm:, # metronome_beats:, # metronome_duration:) expand $var$
// from a story-computed value; the gate arrow survives expansion; a value
// computed in a ~ line on the same step is the one the tag sees; literal
// values still read verbatim.

VAR _title = "Conformance: Timing Variables"
VAR _agentic_ink_schema = "1.11"
VAR bpm = 0
VAR reps = 8
VAR set_secs = 0
VAR hold_secs = 30

-> tempo

=== tempo ===
~ bpm = 18
~ set_secs = (reps * 60) / bpm + 5
# metronome_bpm: $bpm$
# metronome_beats: $reps$
# metronome_duration: $set_secs$
The beat starts at a computed tempo.
...
-> gated_set

=== gated_set ===
# timer: $set_secs$ -> rest
# timer_idle: $hold_secs$ -> rest
The set runs against a computed clock.
...
-> named_timer

=== named_timer ===
# timer: plank
# timer_duration: $hold_secs$
A named hold timer reads its length from a variable.
...
-> rest

=== rest ===
# metronome_bpm: 60
# metronome_stop
Literal values still read verbatim.
-> END
