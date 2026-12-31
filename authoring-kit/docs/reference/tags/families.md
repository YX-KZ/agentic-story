<!-- keywords: direct one character in a group scene, per character beat, standing direction for one character, secret role brief, only one character knows, what a bystander interrupts about, per character interruption topics -->

# families

**Showcase example:** `stories/_showcase/wings/standing_direction.ink`

## `# beat_<slot>:`

Per-slot turn-to direction (per-beat like # beat:; cleared by the beat_ prefix loop).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# beat:`](beat.md), [`# room:`](room.md)

## `# direction_<slot>:`

Per-slot sticky standing direction (a scene override of the story-scoped _direction_\<slot> VAR).

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** prose
- **Expands `$var$`:** yes

**Pitfalls**

- Only the speaking slot sees its direction — use it for secrets other characters must not know.

**Related:** [`# beat_<slot>:`](families.md), [`Scenes, beats, and conversations`](../concepts/dialogue-scenes.md)

## `# interjection_topics_<slot>:`

Per-slot scene override of the character's interjection topics.

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** prose
- **Expands `$var$`:** no

**Related:** [`# interjections:`](interjections.md)
