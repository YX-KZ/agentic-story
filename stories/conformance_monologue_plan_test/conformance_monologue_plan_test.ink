// Conformance fixture (planned monologues, Agentic Ink 1.8) — additive to the
// frozen suites. Locks the # mark: outline surface (accumulator order, $var$
// expansion, raw [overrides] and quoted verbatim values kept verbatim for the
// plan builder), the sticky # words: / # gap: / # max_interrupts: values, and
// the # on_goal: / # on_interrupt: exit lanes (decide / divert / quote /
// direction) with their # option: companions.
//
// NOTE: the walk is ENGINE-level (no LLM, no StoryPlayer), so it exercises tag
// PARSING and clearing only — NOT generation, the playout gate, or the
// interjection routing (StoryPlayer + monologue.ts, covered by unit and mounted
// tests). Monologue beats ride a `...` pause and divert on; with no LLM the
// walk steps straight through.

/*
CHARACTERS:
  mara:
    description: A grieving woman who has decided whose fault it was.
    default: sarah
*/

VAR _title = "Conformance: Planned Monologues"
VAR _agentic_ink_schema = "1.8"
VAR sister = "Lena"
VAR outburst = ""

-> confrontation

// Full shape: count + words + locked gap + interjection budget, a goal with
// its divert, and `decide` routing of the interjection against # option: lines.
=== confrontation ===
# speaker: mara
# type: monologue
# max_statements: 10
# words: 10
# gap: 3 locked
# max_interrupts: 2
# goal: the player says the password nightingale
# on_goal: -> released
# input_var: outburst
# on_interrupt: decide
# option: plea, begs for mercy or apologises -> spared
# option: insult, mocks or threatens the speaker -> death
-> speech

= speech
# beat: Confront the player about your sister's death.
# mark: Introduce yourself
# mark: Talk about your sister $sister$
# mark: How $sister$ died in a car accident [statements: 3]
# mark: Blame the player for her death [words: 5, hold: 6]
# mark: "I blame you for the death of my sister." [hold: 4]
...
-> lecture

// Directed acknowledgment: interruptions allowed, no branching.
=== lecture ===
# speaker: mara
# type: monologue
# max_interrupts: 3
# on_interrupt: Answer the question in one dry sentence, then pick up exactly where you were.
# mark: Explain why the brakes failed
# mark: Explain what the mechanic said
...
-> verdict

// Quoted reply: printed verbatim, no LLM call.
=== verdict ===
# speaker: mara
# type: monologue
# max_interrupts: 1
# on_interrupt: "Not now."
# mark: Deliver the verdict
...
-> sentence

// Unconditional divert on any interjection; the knot after this one has NO
// # type: — it must come back as a conversation (the tag clears on knot change).
=== sentence ===
# speaker: mara
# type: monologue
# max_interrupts: 1
# on_interrupt: -> death
# mark: Pronounce the sentence
...
-> released

=== released ===
# speaker: mara
# beat: Let them go.
# max_exchanges: 0
...
-> END

=== spared ===
Spared.
-> END

=== death ===
# death: She never finished the sentence.
-> END
