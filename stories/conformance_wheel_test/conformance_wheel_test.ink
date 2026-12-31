// 1.2 conformance fixture (dialogue wheel) — every future release keeps this
// story AND src/lib/conformance/wheel.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the WHEELS declaration block (stripped by the preprocessor, exposed
// via getWheels()), quoted-verbatim vs unquoted-hint position values, the
// # wheel: tag surfacing where authored and clearing per-beat (the applied
// preset's GLOBAL stickiness is StoryPlayer state, mirrored to the injected
// _agentic_wheel VAR), the EMPTY # wheel: reset door, inline wheel_* override
// tags surfacing per-beat, the RAW # wheel_slot: choice-tag format
// ("wheel_slot: <position>" — in-bracket and bare-text forms), and the
// _agentic_wheel persistence VAR being auto-declared (blank until a preset
// applies).

/*
WHEELS:
  interrogate:
    x: Back off, Press
    y: Hostile, Sympathetic
    down: "I'm done talking."
    up: soften them up
    mood: tense
    topics: the alibi, the missing knife
    options: 6
  fixed:
    static: true
    left: "No."
    right: "Yes."
*/

VAR _title = "Conformance: Dialogue Wheel"
VAR _agentic_ink_schema = "1.2"

-> interview

=== interview ===
# wheel: interrogate
The suspect leans back in the chair.
The clock on the wall ticks past midnight.
-> pressing

=== pressing ===
# wheel_right: "Yes. Show me."
# wheel_mood: cold
The lamp hums over the table.
* [Get in the car # wheel_slot: right]
    The engine turns over.
    -> verdict
+ Walk away # wheel_slot: left
    -> verdict
* Ask about the money
    -> verdict

=== verdict ===
# wheel:
The night gives no answers.
-> closing

=== closing ===
# wheel: fixed
One question remains.
-> END
