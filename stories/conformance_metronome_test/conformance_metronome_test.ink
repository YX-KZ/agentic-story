// 1.0 conformance fixture (metronome) — every future release keeps this
// story AND src/lib/conformance/metronome.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: metronome_bpm / metronome_sound (sticky), metronome_beats /
// metronome_duration / metronome_stop (per-beat), and the two function doors
// (metronome_set_bpm(), metronome_stop()).

VAR _title = "Conformance: Metronome"
VAR _agentic_ink_schema = "1.0"

-> drum_room

=== drum_room ===
# metronome_bpm: 90
# metronome_sound: click
The beat starts at ninety.
...
-> limited

=== limited ===
# metronome_bpm: 120
# metronome_beats: 8
# metronome_duration: 4
Eight beats at one-twenty, then silence.
...
~ metronome_set_bpm(140)
~ metronome_stop()
-> quiet

=== quiet ===
# metronome_stop
The room falls quiet.
No pulse remains.
-> END
