<!-- keywords: monologue, speech, villain speech, interrogation, character talks at length, say this exact line, dramatic pause, timed lines, let the player interrupt -->

# Write a monologue that hits your points, with pacing and interruptions

A monologue is one character holding the floor. You write the **outline** —
the marks the speech must hit, in order — and the engine writes the words,
one statement at a time. `# type: monologue` belongs to the knot: declare it
in every knot that monologues; the next knot is a conversation again.

## 1. The outline

One `# mark:` per point. A **double-quoted** mark is printed exactly as
written (the LLM leads into it). `# words:` is the soft length of each
statement; a trailing `[statements: N]` gives a mark more than one line,
`[words: N]` changes its length. With no `# max_statements:`, every mark
gets one statement — here 1 + 2 + 1 = 4:

<!-- snippet: recipe_monologue#outline -->
```ink
=== the_hold ===
# speaker: captain
# type: monologue
# words: 14
# beat: The captain has found a stowaway in the cargo hold and is deciding what to do.
# mark: Say where the stowaway was found and how long they have been aboard
# mark: What a stowaway costs a ship this small [statements: 2]
# mark: "You will work your passage, or you will swim."
...
-> the_deck
```

Without `# gap:` each statement waits for a tap. The `...` after the tags is
the normal shape: the monologue plays, the last line waits for the tap, then
the divert runs.

## 2. Timed lines

`# gap: N` auto-plays the speech: the next statement plays N seconds after
the last one finished **and** once it has been generated (a gate — a slow
model never skips a line). A tap never hurries it. `[hold: N]` replaces the
gap before one mark — the dramatic pause:

<!-- snippet: recipe_monologue#timed -->
```ink
=== the_deck ===
# speaker: captain
# type: monologue
# words: 10
# gap: 3
# beat: On deck, the captain points at the storm wall on the horizon.
# mark: Point at the storm and name it
# mark: How the last crew that sailed into one fared [statements: 2]
# mark: Order the stowaway to the ropes [hold: 4, words: 5]
...
-> the_cabin
```

Durations are plain seconds (`3`, `2.5`) — no `s` / `ms` suffixes.

**Always end a timed monologue with the `...`.** The speech then stops on
the final line until the player taps; without it, the divert clears the box
before anyone can read that line.

**Cutting the speech off on purpose** (someone bursts in) is a `# timer:` on
the monologue knot: when it runs out, the story jumps to its knot
mid-sentence. Keep the `...`; the timer simply gets there first.

```ink
=== the_galley ===
# speaker: captain
# type: monologue
# gap: very_short
# timer: 8 -> lookout_shouts
# beat: The captain starts on the rules of the galley.
# mark: Who eats first and who eats last
# mark: What happened to the last cook who stole rations [statements: 2]
...
-> the_deck
```

## 3. Let the player interrupt

There is no Interject box unless you give a budget: `# max_interrupts: N`.
Each interjection is checked in order:

1. `# goal:` met → `# on_goal: -> knot` (here: the password).
2. `# on_interrupt: decide` → the line is classified against this knot's
   `# option:` lines; a winner's `-> knot` is taken. **Anything the
   classifier can't place is acknowledged and the speech resumes** — you
   need no catch-all option.

`# input_var:` also captures what they said:

<!-- snippet: recipe_monologue#interjections -->
```ink
=== the_cabin ===
# speaker: captain
# type: monologue
# max_interrupts: 2
# goal: the player gives the ship's password, albatross
# on_goal: -> trusted
# input_var: outburst
# on_interrupt: decide
# option: mutiny, threatens the captain or the crew -> brig
# option: plea, begs to be set ashore -> ashore
# mark: Demand to know who smuggled them aboard
# mark: Explain that only crew know the ship's word
# mark: "Say it, or say nothing at all."
...
-> ashore
```

Other `# on_interrupt:` values: `-> knot` (always leave), `"Not now."` (a
printed reply, no LLM), or a direction for the reply ("Answer in one dry
sentence, then pick up where you were.").

Rules that keep this reliable:

- Keep `decide` ON the monologue knot. A separate `# decide:` knot reached
  by a divert can't come back to the speech.
- Don't mix prose lines into a monologue — use marks (quoted for exact lines).
- Delivery markup works in statements as in conversation (`!!yell!!`,
  `((whisper))`, `[[key name]]`); put it inside a quoted mark to force it.

## 4. Buttons during the speech, or after it

Where you put the choices decides when the player sees them:

- **Right after the tags (no `...`)** — breakout buttons, on screen the
  **whole time** the speech plays. Clicking one ends it on the spot and
  follows the choice; unsaid lines are never said.
- **After a `...`** — the buttons appear once the speech is over.

Add the empty `+ []` choice too: the player never sees it, and the story
takes it when the speech runs to its end.

<!-- snippet: recipe_monologue#breakaway -->
```ink
=== the_rigging ===
# speaker: captain
# type: monologue
# words: 12
# beat: The new hand is up the rigging; the captain shouts the lesson up from the deck.
# mark: Name the three knots every hand must know
# mark: What a badly tied sail does in a storm [statements: 2]
+ [Climb down and walk off] -> walked_off
+ [] -> first_watch
```

Buttons for only part of a speech: split it into two monologue knots.

**See also:** [`# mark:`](../reference/tags/mark.md),
[`# gap:`](../reference/tags/gap.md),
[`# on_interrupt:`](../reference/tags/on_interrupt.md),
[`# max_interrupts:`](../reference/tags/max_interrupts.md),
[diagnostics/interrupt-handler-without-budget](../diagnostics/interrupt-handler-without-budget.md).
