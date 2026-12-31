// 1.x conformance fixture (contentless-knot tag flush) — added 2026-07-05.
// ADDITIVE-FOREVER: every future release keeps this story AND
// src/lib/conformance/tagFlush.test.ts green UNMODIFIED. Extend coverage by
// adding new fixtures, never by editing this one.
//
// Locks: tags emitted in a CONTENTLESS knot flush as their own empty step the
// moment the flow diverts to a DIFFERENT knot — before that knot's logic
// (routing conditionals) runs — so tag handlers apply in document order. The
// stitch-local shape ("tags then -> first_stitch")
// keeps its ride-through: those tags attach to the stitch's first line with
// no separate flush step.

/*
CHARACTERS:
  guide:
    description: A steady museum guide for flush testing.
    tags: calm, conformance
*/

VAR _title = "Conformance: Contentless-Knot Tag Flush"
VAR _agentic_ink_schema = "1.0"

// Written by the walker's onStep probe when the flushed tag is observed —
// stands in for a real handler side effect (outfit index, stat write, ...).
VAR gate = 0

-> local_ride

// Stitch-local divert: the # speaker: tag rides onto the stitch's first line
// exactly as before — the flush must NOT fire inside one knot.
=== local_ride ===
# speaker: guide
-> opening

= opening
Local ride line.
-> logic_hop

// Contentless logic knot: the tag below must FLUSH (empty step, tag visible)
// when the flow leaves for the router — the probe then writes gate=1 BEFORE
// the router's conditional evaluates.
=== logic_hop ===
# outfit_series: +1
-> router

=== router ===
{ gate == 1:
    Routed with the flushed value.
- else:
    Routed too early.
}
-> wrap

=== wrap ===
The flush conformance walk is complete.
A second line so sticky tags clear before END.
-> END
