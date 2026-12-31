<!-- keywords: bad-wheel-value, checker diagnostic, lint rule -->

# `bad-wheel-value`

A WHEELS block line or property is invalid.

Wheel presets use 2-space indent for the wheel name (`  name:`) and 4-space for properties (`    key: value`). Quoted position values are verbatim; unquoted ones are LLM hints — which conflict with `static`. The invalid property is ignored.
