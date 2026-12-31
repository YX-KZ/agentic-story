<!-- keywords: rhythm beat, metronome tempo, music timing game, metronome click sound, change the beat sound, beats per measure, accent beat, metronome run length, how long the beat plays, stop the metronome, end the rhythm section -->

# metronome

## `# metronome_bpm:`

Metronome tempo; starts the metronome when set.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** number
- **Expands `$var$`:** yes

**Related:** [`metronome_set_bpm(bpm)`](../functions/metronome.md), [`# metronome_stop:`](metronome.md)

## `# metronome_sound:`

Metronome tick sound.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** one of `click` · `beep` · `drum` · `none`
- **Expands `$var$`:** no

**Related:** [`# metronome_bpm:`](metronome.md)

## `# metronome_beats:`

Stop the metronome after N beats.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** integer
- **Expands `$var$`:** yes

**Related:** [`# metronome_bpm:`](metronome.md)

## `# metronome_duration:`

Stop the metronome after N seconds.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** seconds (plain number) or a preset (`very_short`, `short`, `medium`, `long`, `very_long`, `marathon`) — unit suffixes are illegal
- **Expands `$var$`:** yes

**Related:** [`# metronome_bpm:`](metronome.md)

## `# metronome_stop:`

Stop the metronome. Dual door with the metronome_stop() function.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** none (a bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`# metronome_bpm:`](metronome.md), [`metronome_stop()`](../functions/metronome.md)
