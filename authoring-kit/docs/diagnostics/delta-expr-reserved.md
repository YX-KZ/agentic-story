<!-- keywords: delta-expr-reserved, checker diagnostic, lint rule -->

# `delta-expr-reserved`

Invalid delta expression.

Deltas follow `('+'|'-'|'=')(N | NdM | ran(a,b))` — e.g. `+5`, `-2`, `=10`, `+1d6`, `+ran(1,3)`. `# stat:` accepts the full grammar; `# outfit_series:` only plain `+N` / `-N` / `N`.
