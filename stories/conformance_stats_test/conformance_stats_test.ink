// 1.0 conformance fixture (stats & scoring) — every future release keeps this
// story AND src/lib/conformance/stats.test.ts green UNMODIFIED.
// Extend coverage by adding new fixtures, never by editing this one.
//
// REVISED 2026-07 (pre-1.0, one-time break, user sign-off): the built-in
// relationship stats collapsed to `standing`/`willing` (Know/Feel/Do model) and
// `# affinity_target:` was renamed `# standing_target:`. Old built-ins
// (affinity/trust/respect/fear) were removed; this fixture and its test were
// updated together. The FROZEN surface it locks — the # stat: delta grammar,
// _stats accumulation, the llm_scoring family, and STORY_STAT — is unchanged.
//
// Locks: the full # stat: delta grammar (('+'|'-'|'=')(N | NdM | ran(a,b))),
// multi-stat accumulation into _stats, the llm_scoring companion-tag family,
// and STORY_STAT declaration + increment + bare-read syntax.

/*
CHARACTERS:
  guard:
    description: A gruff gate guard for stats testing.
    tags: gruff, conformance
*/

VAR _title = "Conformance: Stats & Scoring"
VAR _agentic_ink_schema = "1.0"

STORY_STAT visits = 0

-> stats_scene

=== stats_scene ===
# speaker: guard
# max_exchanges: 0
-> apply

= apply
# stat: guard, standing, +5
# stat: guard, willing, -1d4
# stat: guard, resolve, =10
# stat: guard, patience, +ran(1,3)
Four delta forms ride one segment.
...
~ STORY_STAT.increment("visits")
{ STORY_STAT.visits >= 0: The lifetime counter is readable in a conditional. }
-> scored

=== scored ===
# llm_scoring: true
# score_hints: +5 kindness, -5 rudeness.
# score_var: total_score
# score_range: 0-10
# standing_target: guard
# score_hidden: false
# score_label: Kindness
The judge reads these settings at conversation end.
...
-> stats_done

=== stats_done ===
Stats conformance complete.
Every delta form above is frozen 1.0 grammar.
-> END
