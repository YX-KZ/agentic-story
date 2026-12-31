// Conformance fixture (death, Agentic Ink 1.7) — additive to the frozen
// suites. Locks the # death: / # death_hint: tag surface: prose values,
// $var$ expansion (both are expandable), per-beat scoping, and the authoring
// contract that the death knot plays its prose then diverts to END.
//
// NOTE: the walk is ENGINE-level (no StoryPlayer), so it exercises tag
// PARSING and expansion — NOT the death screen, times_died bookkeeping, or
// the autosave/checkpoint interplay (covered by the mounted
// deathScreenPattern test).

VAR _title = "Conformance: Death"
VAR _agentic_ink_schema = "1.7"
VAR hero = "Mara"

-> ledge

=== ledge ===
The ledge crumbles underfoot, and the far side looks close enough.
+ [Leap the gorge] -> the_fall
+ [Back away] -> safe_path

=== the_fall ===
# death: The gorge claims $hero$.
# death_hint: Look for the rope bridge next time.
The far side was farther than it looked.
-> END

=== safe_path ===
A wise retreat — the rope bridge is a mile upstream.
-> END
