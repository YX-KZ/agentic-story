<!-- keywords: standing and willing, character changes over time, betrayal consequences, relationship dynamics, earn a character's trust, character reacts differently -->

# Relationship stats — how characters change over time

Every character carries three built-in stats — the Know / Feel / Do model:

- **`familiar`** — how well they KNOW the player. A meeting counter
  (0..∞) the engine maintains for you (details below); stories never
  write it, only read it.
- **`standing`** — how they FEEL about the player (−100..100). Moved by
  how the player treats them.
- **`willing`** — how much they'll DO for the player (−100..100). Moved by
  earned trust, favors, obligation.

Values live with the CHARACTER and persist forever, across sessions and
across stories. That is the whole point: betray a character today and
they are colder in every future story; spend three adventures earning
their trust and they will bend rules for you in the fourth.

## The loop that makes characters feel alive

1. **The story moves a stat.** Two doors, both under the author's
   control: the **authored** door —
   [`# stat: vendor, standing, +5`](../tags/stat.md), you pick the
   moment and the size (this is the only door unless you opt into the
   second) — and the **judged** door —
   [`# standing_target:`](../tags/scoring.md), where a neutral judge
   (never the character) evaluates the finished conversation against
   your `# score_hints:` rubric and applies a delta hard-clamped to
   −5…+5. Judged conversations nudge; authored moments swing.
2. **The character's ladder converts the number into behavior.** Ladders
   in the [character file](../characters/character-files.md) map value
   bands to stage direction that is injected automatically as the value
   moves — cross a band boundary and the character's manner changes with
   no story wiring at all.
3. **The story can branch on the numbers** with the read functions —
   `standing(vendor)`, `willing(vendor)`, `familiar(vendor)`,
   `stat(vendor, custom_name)` — gating scenes, choices, and endings on
   the relationship the player actually built.

Standing and willing are deliberately separate axes: a character can like
the player but refuse to stick their neck out (+standing, −willing), or
despise them while grudgingly obliged to help (−standing, +willing). Play
the axes against each other — it is where the interesting characters live.

## `familiar` — the automatic meeting counter

`familiar` increments by exactly one each time a story session starts
with that character in the cast — playing a story with the vendor five
times means `familiar(vendor)` is 5, whatever roles they played. There is
no tag to write it; it is the engine's ground truth for "how many times
have we actually met."

The character is always told the count ("you have met this player N
times before"), so returning players get recognized with zero authoring.
For graduated flavor, the character file can add an optional `[familiar]`
ladder (floor 0) — "a stranger" at 0, "a regular" at 5, "an old friend"
at 20 — exactly like the standing/willing ladders.

## Craft guidance

- **Small deltas at meaningful moments.** `+5` for kindness, `−20` for a
  betrayal. Constant micro-adjustments turn the relationship into noise.
  Dice deltas (`+1d6`) add texture; `=` overrides should be rare and
  dramatic.
- **Mirror the ladder bands when you branch.** If the character's ladder
  changes tone at 25, gate the confession scene at
  `{ standing(vendor) > 25: ... }` — the scene unlocks exactly when the
  character starts sounding like it.
- **Branch on `familiar` for structure.** `{ familiar(vendor) > 0:
  -> reunion | -> first_meeting }` is the canonical returning-player
  fork; pair it with [memory recall](memory-system.md) so the reunion
  has content, not just recognition.
- **Custom stats** (any other name — `suspicion`, `drunkenness`) belong
  to the story's design but are stored on the character too; they floor
  at 0.

**See also:** [`# stat:`](../tags/stat.md),
[scoring](../tags/scoring.md),
[relationship ladders](../characters/character-files.md),
[what persists](persistence.md),
[the memory system](memory-system.md) — stats are the numbers; memory is
the story the character tells themselves about why.
