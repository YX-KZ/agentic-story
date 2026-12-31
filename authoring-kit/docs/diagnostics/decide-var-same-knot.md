<!-- keywords: decide-var-same-knot, checker diagnostic, lint rule -->

# `decide-var-same-knot`

The decide result variable is read in the same knot that sets it — it still holds the previous value.

`{decide_var …}` in the same knot is evaluated BEFORE the # decide: handler writes it (same Continue). Route with per-option `-> knot` diverts instead, or branch on the variable in a knot this one diverts to.
