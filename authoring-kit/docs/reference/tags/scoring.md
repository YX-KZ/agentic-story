<!-- keywords: score the conversation, judge how the player did, grade persuasion, points for roleplay, guide the scoring judge, what counts as success, store the score in a variable, points into ink variable, score bounds, score from 0 to 10, conversation changes relationship, judged standing change, let how the player talks affect standing, character observes player traits, personality observation, hide the score change, secret scoring, name the score toast, label the points popup -->

# scoring

**Showcase example:** `stories/_showcase/wings/dialogue.ink`, `stories/_showcase/wings/gift_shop.ink`

## `# llm_scoring:`

Score the conversation once at its end.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

The judge is a NEUTRAL evaluator on the helper slot — never the character. It sees the scene direction, the full attributed transcript, and your # score_hints: verbatim as its scoring rules, and returns structured JSON. Fires once, at whichever conversation exit comes first (an exiting choice, an # after_exchanges: cut, or the chat winding down); on any failure it applies nothing.

**Pitfalls**

- Scoring runs ONCE at conversation end, not per exchange.
- # score_hints: is REQUIRED — without it, scoring is disabled with a warning.

**Related:** [`# score_hints:`](scoring.md), [`# score_var:`](scoring.md), [`# standing_target:`](scoring.md), [`Score how well the player persuades a character`](../../recipes/llm-scored-persuasion.md)

## `# score_hints:`

Guidance for the scoring judge.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Pitfalls**

- Required for scoring; be specific with point values — the judge follows your rubric literally.

**Related:** [`# llm_scoring:`](scoring.md)

## `# score_var:`

Ink variable receiving the points score.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Related:** [`# llm_scoring:`](scoring.md), [`# score_range:`](scoring.md)

## `# score_range:`

Score bounds, e.g. 0-10.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `min-max`
- **Expands `$var$`:** no

**Related:** [`# score_var:`](scoring.md)

## `# standing_target:`

Character slot receiving a judged standing delta at conversation end — separate from the points score, clamped to -5..+5, applied through the same pipeline as # stat:.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

This is the OPT-IN second door into standing (the first is an authored # stat: delta). With it present, the judge returns target_standing — a value SEPARATE from the points score — which is hard-clamped to -5..+5 and then applied through the exact same pipeline as # stat: (Bridge, state file, Transparency Pane). A judged conversation can nudge a relationship, never swing it; big dramatic moves (a betrayal's -20) stay authored. Without this tag, scoring never touches standing.

**Related:** [`# llm_scoring:`](scoring.md), [`# stat:`](stat.md), [`Relationship stats — how characters change over time`](../concepts/relationship-stats.md)

## `# trait_observer:`

Character slot that observes traits during scoring.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

The third judged outcome, silent by design. With this tag the judge also returns hidden_scores — personality traits it saw in the player (curious, empathetic, dismissive, ...), each -3..+3 — and every non-zero trait is written as a CUSTOM STAT on the named slot through the same pipeline as # stat: \<slot>, \<trait>, +N: persisted to the character's state file, readable later with stat(slot, "trait"), visible in the Transparency Pane, never shown to the player. The tag alone enables the field; the rubric does not need to mention traits (though it may name the ones you care about).

**Pitfalls**

- Trait names are the judge's lowercase words, so read them back defensively — stat(slot, "curious") is 0 when the judge never used that word.

**Related:** [`# llm_scoring:`](scoring.md), [`# stat:`](stat.md)

## `# score_hidden:`

Hide the score change from the player.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`# llm_scoring:`](scoring.md)

## `# score_label:`

Player-visible label for the score change.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# llm_scoring:`](scoring.md)
