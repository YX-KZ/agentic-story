// Conformance fixture (media_random) — additive to the frozen 1.0 media suite.
// Every future release keeps this story AND src/lib/conformance/mediaRandom.test.ts
// green UNMODIFIED. Extend coverage by adding new fixtures, never by editing this
// one or the frozen conformance_media_test.
//
// Locks: the per-beat # media_random cycle directive (present-on-its-step,
// cleared-on-the-next, like media_next/media_prev) and its ~ media_random()
// programmer-door twin.

VAR _title = "Conformance: Media Random"
VAR _agentic_ink_schema = "1.2"

-> shuffle

=== shuffle ===
# media_random
A random image from the pool appears.
...
# media_random
Another random image replaces it.
...
-> shuffle_fn

=== shuffle_fn ===
~ media_random()
The programmer door shuffles too.
...
-> shuffle_done

=== shuffle_done ===
The random wing closes.
-> END
