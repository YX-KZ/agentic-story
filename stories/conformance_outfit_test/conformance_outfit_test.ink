// 1.0 conformance fixture (outfits) — every future release keeps this story
// AND src/lib/conformance/outfit.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the # outfit: / outfit_for / outfit_not per-beat tags, the
// outfit_series plain delta grammar (+N / -N / absolute — no dice/ran), and
// the auto-injected <slot>_outfit* VAR set every character slot receives.

/*
CHARACTERS:
  dresser:
    description: A quick-change artist for outfit testing.
    tags: fashion, conformance
*/

VAR _title = "Conformance: Outfits"
VAR _agentic_ink_schema = "1.0"

-> dressing_room

=== dressing_room ===
# speaker: dresser
# outfit: something for the stage
# outfit_for: dresser
# outfit_not: casual, plain
The wardrobe team picks a stage look.
...
-> ladder

=== ladder ===
# outfit_series: +1
One step up the series.
...
# outfit_series: 3
Then straight to the third tier.
...
-> curtain

=== curtain ===
The curtain falls.
The wardrobe rack rolls away.
-> END
