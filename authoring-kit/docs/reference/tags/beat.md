<!-- keywords: direct what the character says, scene direction for one line, generated dialogue prompt, make the character talk about -->

# `# beat:`

Direction for one generated dialogue beat.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Pitfalls**

- One beat per segment; prose sharing the segment plays in document order, one tap per piece.
- Looping/menu scenes should be static prose with NO beat — each shared segment costs a tap.

**Related:** [`# speaker:`](speaker.md), [`# goal:`](goal.md), [`# beat_<slot>:`](families.md), [`Scenes, beats, and conversations`](../concepts/dialogue-scenes.md)

**Showcase example:** `stories/_showcase/_showcase.ink`
