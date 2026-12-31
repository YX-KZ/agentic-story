<!-- keywords: declare wheel presets, custom dialogue wheel layout, radial menu -->

# `/* WHEELS: */` — word-wheel presets

The word wheel is a radial choice interface (controller/touch friendly).
Presets declare a layout once; [`# wheel:`](../tags/wheel.md) switches
between them (bare `# wheel:` resets to the automatic default).

```ink
/*
WHEELS:
  interrogation:
    x: pressure
    y: warmth
    up: "Press harder"
    down: comfort them
    options: 4
    show_axes: true
*/

=== questioning ===
# wheel: interrogation
```

- Two-space indent for the wheel name, four-space for properties.
- Position values (`up:`, `down_left:`, …): **quoted = verbatim** button
  text; **unquoted = a hint** the model fills in tone with. Unquoted hints
  conflict with `static: true` (no model fill) — the checker flags it.
- Pin an individual Ink choice to a position from inside its bracket:
  `* [Get in # wheel_slot: right]`.

**Related:** [wheel tags](../tags/wheel.md),
[diagnostics/bad-wheel-value](../../diagnostics/bad-wheel-value.md).
