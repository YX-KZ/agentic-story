<!-- keywords: branch on what the player typed, classify free text, route typed input to knots, understand player intent, store which option won, decision result variable, decide option branch, classification case, conversation goal -->

# decide

**Showcase example:** `stories/_showcase/wings/conversation.ink`

## `# decide:`

LLM classifier: pick the best-matching # option: for this (usually $var$-expanded) input, then jump to that option's `-> knot` divert. Pair with one or more # option: lines. Add # decide_var: to also record the chosen label. Author on a tags-only logic knot that ends in a fallback divert — that divert is the no-verdict lane: empty input, an unparseable response, a timeout, or an LLM error all decline to jump (never a guessed option).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Pitfalls**

- Open conversation should be an explicit `chat` option; the trailing divert is failure safety only.

**Related:** [`# input_var:`](input_var.md), [`decide-without-options`](../../diagnostics/decide-without-options.md), [`Branch the story based on what the player types`](../../recipes/route-typed-input.md)

## `# decide_var:`

Optional Ink VAR that records the label # decide: chose (for counting/display/reuse). Omit for the pure divert-routing case.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Related:** [`# decide:`](decide.md), [`decide-var-same-knot`](../../diagnostics/decide-var-same-knot.md)

## `# option:`

A labeled choice for # decide: (or for a conversation's # on_reply: decide / a monologue's # on_interrupt: decide). First comma-field is the label; the rest is the description that guides the LLM; an optional trailing `-> knot` is where the classifier jumps if this option wins. Repeatable — multiple # option: lines accumulate for one classification.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `label, description  — or —  label, description -> knot`
- **Expands `$var$`:** no

**Related:** [`# decide:`](decide.md), [`# on_reply:`](on_reply.md)
