// 1.0 conformance fixture (salient memories) — every future release keeps
// this story AND src/lib/conformance/salientMemory.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// Locks: the # memory_event: authored-key-memory tag ($var$-expandable,
// per-beat), the # memory_recall: retrieval tag (reserved values `outcome`
// and `random`, plus free semantic queries; per-beat, $var$-expandable),
// the _memory_outcome routing VAR, and the opt-in <slot>_memory_count VAR
// (declared by the author, populated by StoryPlayer at load — 0 headless).

/*
CHARACTERS:
  keeper:
    description: An archivist of dreams for salient memory testing.
    tags: quiet, conformance
*/

VAR _title = "Conformance: Salient Memories"
VAR _agentic_ink_schema = "1.0"
VAR _memory_outcome = "story_only"
VAR keeper_memory_count = 0
VAR final_score = 87
VAR foe = "the archive beast"

-> reunion

=== reunion ===
# speaker: keeper
# memory_recall: outcome
The keeper glances up from the ledger.
{ keeper_memory_count > 0:
    The keeper studies your face like a returning patron's library card.
- else:
    The keeper looks up at a stranger.
}
...
-> battle

=== battle ===
# speaker: keeper
# memory_event: The player defeated $foe$ with $final_score$ points.
The stacks shudder as the beast falls.
...
Dust settles between the shelves.
-> dream_within

=== dream_within ===
# no_memory: true
# speaker: keeper
# memory_event: This dream event is suppressed at runtime and stored nowhere.
A dream of a victory that never happened.
...
-> finale

=== finale ===
# speaker: keeper
# memory_recall: what happened during the battle with $foe$
The keeper seems about to mention something from long ago.
The archive doors swing shut behind you.
-> END
