// Conformance fixture (checkpoints, Agentic Ink 1.7) — additive to the frozen
// suites. Locks the # checkpoint: tag surface: prose label, per-beat
// clearing, and — deliberately — NON-expansion ($var$ markers stay literal:
// the label's slug is the checkpoint slot's identity, so expansion would fork
// one authored checkpoint into per-cast slots).
//
// NOTE: the walk is ENGINE-level (no StoryPlayer, no save backend), so it
// exercises tag PARSING and lifecycle — NOT the silent slot write, the
// Continue-dialog chapter list, or the death screen's Continue button
// (covered by the mounted checkpointPattern test).

VAR _title = "Conformance: Checkpoint"
VAR _agentic_ink_schema = "1.7"
VAR hero = "Mara"

-> chapter_one

=== chapter_one ===
# checkpoint: Chapter One
The road out of the valley begins at a rusted gate.
-> interlude

=== interlude ===
Rain follows them for a day and a night.
-> chapter_two

=== chapter_two ===
# checkpoint: Chapter Two — $hero$ Rises
The bridge falls away behind them; there is no going back.
-> ending

=== ending ===
The road ends at the sea.
-> END
