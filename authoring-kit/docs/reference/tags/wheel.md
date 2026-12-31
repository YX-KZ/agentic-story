<!-- keywords: word wheel, radial choice menu, dialogue wheel preset, controller friendly choices, pin a choice to a wheel position, put this choice on the right side, wheel axis label horizontal, name the wheel x axis, wheel axis label vertical, name the wheel y axis, wheel position up, top wheel option, wheel position up right, upper right wheel option, wheel position right, right wheel option, wheel position down right, lower right wheel option, wheel position down, bottom wheel option, wheel position down left, lower left wheel option, wheel position left, left wheel option, wheel position up left, upper left wheel option, wheel mood coloring, tone tint on wheel options, wheel fill mode, how wheel options are generated, wheel option count, how many wheel entries, wheel without llm fill, verbatim wheel entries, show wheel axis labels, display wheel axes, wheel color coding, color the wheel choices, turn the wheel off, disable the word wheel, suggest wheel topics, wheel conversation subjects -->

# wheel

**Showcase example:** `stories/_showcase/wings/conversation.ink`

## `# wheel:`

Apply a named wheel preset declared in the /* WHEELS: */ header block. Sticky GLOBAL: stays active until the next # wheel: tag. EMPTY value resets to the zero-effort auto default. Unknown names warn and play (current preset keeps).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Related:** [`/* WHEELS: */`](../blocks/wheels.md), [`# input:`](input.md), [`undeclared-wheel`](../../diagnostics/undeclared-wheel.md)

## `# wheel_slot:`

Pin an Ink choice to a wheel position. Put it INSIDE the bracket (`* [Get in # wheel_slot: right]`) or on bare choice text — a tag AFTER `]` silently fails to attach (linted). Untagged choices are LLM-placed.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** one of `up` · `up_right` · `right` · `down_right` · `down` · `down_left` · `left` · `up_left`
- **Expands `$var$`:** no

**Related:** [`# wheel:`](wheel.md), [`wheel-slot-misplaced`](../../diagnostics/wheel-slot-misplaced.md)

## `# wheel_x:`

X-axis pole labels as a comma pair: left pole, right pole (e.g. `Back off, Press`).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `NegPole, PosPole`
- **Expands `$var$`:** no

**Related:** [`# wheel:`](wheel.md)

## `# wheel_y:`

Y-axis pole labels as a comma pair: bottom pole, top pole (e.g. `Hostile, Sympathetic`).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `NegPole, PosPole`
- **Expands `$var$`:** no

**Related:** [`# wheel:`](wheel.md)

## `# wheel_up:`

Wheel position content: quoted = said verbatim, unquoted = LLM hint written in the player's voice.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# wheel:`](wheel.md)

## `# wheel_up_right:`

Wheel position content (see # wheel_up:).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# wheel:`](wheel.md)

## `# wheel_right:`

Wheel position content (see # wheel_up:).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# wheel:`](wheel.md)

## `# wheel_down_right:`

Wheel position content (see # wheel_up:).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# wheel:`](wheel.md)

## `# wheel_down:`

Wheel position content (see # wheel_up:).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# wheel:`](wheel.md)

## `# wheel_down_left:`

Wheel position content (see # wheel_up:).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# wheel:`](wheel.md)

## `# wheel_left:`

Wheel position content (see # wheel_up:).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# wheel:`](wheel.md)

## `# wheel_up_left:`

Wheel position content (see # wheel_up:).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# wheel:`](wheel.md)

## `# wheel_mood:`

Emotional register hint for the LLM fill (e.g. tense, playful).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# wheel:`](wheel.md)

## `# wheel_mode:`

Free-form question-type hint for the LLM fill (e.g. interrogation, smalltalk, locations).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Related:** [`# wheel:`](wheel.md)

## `# wheel_options:`

Segment cap for this wheel (2-8); segments widen proportionally.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** integer, min 2, max 8
- **Expands `$var$`:** no

**Related:** [`# wheel:`](wheel.md)

## `# wheel_static:`

No LLM fill: only concrete segments render (quoted positions, pinned choices, HUD actions). Hint positions cannot be realized (linted).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`# wheel:`](wheel.md)

## `# wheel_show_axes:`

Show faint axis pole labels at the cardinal points.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`# wheel:`](wheel.md)

## `# wheel_color_code:`

Sentiment tint on SAY segments (agree/disagree/neutral). Kind-based coloring of choice/HUD segments is always on and not affected.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`# wheel:`](wheel.md)

## `# wheel_enabled:`

Scene-scoped wheel off-switch (false = text input only for this knot).

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** `true` / `false` (bare tag means `true`)
- **Expands `$var$`:** no

**Related:** [`# wheel:`](wheel.md)

## `# wheel_topics:`

Topic hints for the LLM fill (things already revealed in the story, never spoilers).

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** comma-separated list (tokens trimmed, empties dropped)
- **Expands `$var$`:** no

**Related:** [`# wheel:`](wheel.md)
