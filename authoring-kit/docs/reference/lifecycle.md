<!-- keywords: sticky vs per-beat tags, when tags clear, tag lasts how long -->

# Tag lifecycle

Every tag is one of two kinds — each reference page states which:

- **Sticky** — persists within the knot until overridden, clears on knot
  change. Scene state: `# speaker:`, `# room:`, `# media:`,
  `# max_exchanges:`, memory scopes.
- **Per-beat** — fires once for the next generated moment, then clears:
  `# beat:`, `# goal:`, `# memory_event:`, `# memory_recall:`, `# stat:`.

Consequences worth internalizing:

1. **Knot change is the great reset.** Sticky tags, the displayed image,
   and the text box all reset at a knot boundary. If something must
   survive a knot change, it needs its own mechanism —
   [`# media_persistent:`](tags/media-options.md) for the image, the
   `_direction_<slot>` VAR for standing direction, stats/memory for state.
2. **Repeating a sticky tag re-applies it** — `# media:` with the same
   value does not re-fire; with a new value it does.
3. **`# media_*` option tags are consumed by the next media fire** in the
   segment — they configure that one fire only.
4. **Tags attach to the next content line.** A knot with only tags before
   its first stitch has nothing to attach to and needs an explicit divert
   (see [scene structure](concepts/dialogue-scenes.md)).
5. **Contentless logic knots flush their tags at exit** — a knot that is
   only tags plus a divert to another knot fires those tags before the
   destination's logic runs, so "process then route" knots work.
