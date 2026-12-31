<!-- keywords: persuasion check, judge the conversation, roleplay grading, convince the guard -->

# Score how well the player persuades a character

A NEUTRAL judge (never the character) evaluates the whole conversation
ONCE when it ends, against the rubric you write in `# score_hints:`. It
returns two separate things: the points score (into your Ink variable)
and — only because `# standing_target:` opts in — a relationship delta,
hard-clamped to −5…+5 and applied exactly like an authored
[`# stat:`](../reference/tags/stat.md). Declare the score VAR at the top
of the file (`VAR persuasion_score = 0`).

## The scored conversation

`# score_hints:` tells the judge what counts; `# standing_target:` routes a
relationship change to that character as a side effect:

<!-- snippet: recipe_scoring#scored_conversation -->
```ink
=== gate ===
# speaker: gatekeeper
# max_exchanges: 4
# after_exchanges: 4 -> verdict
# show_choices: always
# llm_scoring: true
# score_hints: Reward honesty, specific reasons for entry, and respect. Penalize threats and bluster.
# score_var: persuasion_score
# score_range: 0-10
# standing_target: gatekeeper
# beat: Challenge the traveler to explain why the gate should open for them.

+ [Give up and camp outside] -> camp
```

## Read the score AFTER the conversation

Scoring happens at conversation end, so the branch lives in the knot the
conversation exits to — never in the same knot:

<!-- snippet: recipe_scoring#read_the_score -->
```ink
=== verdict ===
{ persuasion_score >= 6:
    -> gate_opens
}
-> gate_stays_shut
```

Write both outcomes to be satisfying: a failed check that explains what a
better argument sounded like teaches the player to roleplay harder.

**See also:** [scoring tags](../reference/tags/scoring.md),
[`# stat:`](../reference/tags/stat.md),
[`# after_exchanges:`](../reference/tags/after_exchanges.md).
