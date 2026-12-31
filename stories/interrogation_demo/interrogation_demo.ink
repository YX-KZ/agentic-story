// Interrogation — a planned-monologue demo (Agentic Ink 1.8).
//
// Four monologues, each showing one thing the outline tags buy an author:
//   cold_open   # mark: lines with a verbatim close, # words:, a timed # gap:
//   the_demand  a # goal: password exit, `# on_interrupt: decide` with
//               # option: branches (plea / insult), # input_var: capture,
//               and the resume lane for anything the classifier can't place
//   silence     a DIRECTED acknowledgment (# on_interrupt: <direction>)
//   verdict     a short gap and a quoted reply (# on_interrupt: "…")
//
// Play it to see: statement 1 typing while the rest still decode, the gate
// releasing lines on time (the standard timer shows each wait; taps never
// hurry it), and the Transparency Pane (Ctrl+D) logging the plan, the goal
// judgment, the classifier verdict and the # input_var: write.

/*
CHARACTERS:
  interrogator:
    description: A patient interrogator who never raises their voice. They already know the answer; they want to hear it said.
    default: aria_vale_base
*/

VAR _title = "Interrogation"
VAR _agentic_ink_schema = "2.0"
VAR outburst = ""

-> cold_open

// ── A timed opening: three marks, the last one verbatim ──────────────────
=== cold_open ===
# speaker: interrogator
# type: monologue
# gap: 3
# words: 12
# beat: A bare room, one lamp. The player was brought in an hour ago and has not been told why.
# mark: Switch on the lamp and introduce yourself, flatly
# mark: Explain that the player was seen leaving the Meridian at midnight [statements: 2]
# mark: "You have one chance to say the word that gets you out of this room." [hold: 2]
...
-> the_demand

// ── The demand: a password ends it; an insult ends it worse ──────────────
=== the_demand ===
# speaker: interrogator
# type: monologue
# max_statements: 6
# words: 10
# gap: 4
# max_interrupts: 3
# goal: the player says the password nightingale
# on_goal: -> released
# input_var: outburst
# on_interrupt: decide
# option: plea, begs, apologises, or asks for mercy -> spared
# option: insult, mocks, threatens, or swears at the interrogator -> death
# beat: Press the player for the password. You know they know it. Anything that is not a plea, an insult, or the word itself gets a short, cold acknowledgment and you carry on.
# mark: Demand the password, then let the silence sit
# mark: Describe, without drama, what happens to people who stay quiet in this room [statements: 2]
# mark: Count down from three — one number per statement [statements: 3]
...
-> silence

// ── Silence: interruptions allowed, answered dryly, never derailing ────────
=== silence ===
# speaker: interrogator
# type: monologue
# words: 14
# max_interrupts: 2
# on_interrupt: Answer in one dry sentence without raising your voice, then pick up exactly where you left off.
# mark: Note that the player said nothing useful
# mark: "Silence is also an answer."
...
-> verdict

// ── Verdict: a short gap and a scripted brush-off ─────────────────────────
=== verdict ===
# speaker: interrogator
# type: monologue
# gap: 2
# max_interrupts: 1
# on_interrupt: "Not now."
# mark: Deliver the verdict in a single breath
# mark: "We are done here."
...
-> END

=== released ===
# speaker: interrogator
# max_exchanges: 0
# beat: The player said the word. Let them go, and let a flicker of surprise show that they knew it.
...
-> END

=== spared ===
# speaker: interrogator
# max_exchanges: 0
# beat: They begged. Tell them that begging worked, this once, and dismiss them.
...
-> END

=== death ===
# death: The interrogator's patience ran out. The last thing you said was: $outburst$
-> END
