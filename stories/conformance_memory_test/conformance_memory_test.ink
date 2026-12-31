// 1.0 conformance fixture (memory control) — every future release keeps this
// story AND src/lib/conformance/memory.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: no_memory, the memory_scope enum, memory_store: off,
// no_image_context, and the per-beat memory_horizon signpost tag.

/*
CHARACTERS:
  keeper:
    description: An archivist of dreams for memory testing.
    tags: quiet, conformance
*/

VAR _title = "Conformance: Memory Control"
VAR _agentic_ink_schema = "1.0"

-> dream

=== dream ===
# no_memory: true
# speaker: keeper
A dream leaves no trace in anyone's memory.
...
-> recall_shaping

=== recall_shaping ===
# memory_scope: story
# memory_store: off
# no_image_context: true
This scene recalls only this story and stores nothing new.
...
-> horizon

=== horizon ===
# memory_horizon: true
A playthrough boundary is marked here.
The story is over for tonight.
-> END
