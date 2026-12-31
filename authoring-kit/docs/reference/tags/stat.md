<!-- keywords: change a character stat, raise standing, relationship points, custom stat like drunkenness, add points to a character -->

# `# stat:`

Apply a stat delta via the Bridge API. Order: character SLOT first, then the stat name, then the delta. Delta grammar ('+'|'-'|'=')(N | NdM | ran(a,b)). stat_name may be a built-in (standing/willing, both −100…100) or any custom name you invent (e.g. drunkenness), stored on the character and floored at 0. Same name as the stat() reader function (tag writes, function reads).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `slot, stat_name, <delta>`
- **Expands `$var$`:** no

**Pitfalls**

- Order is `slot, stat_name, delta` — character slot FIRST.

**Related:** [`# llm_scoring:`](scoring.md), [`Relationship stats — how characters change over time`](../concepts/relationship-stats.md), [`What persists between sessions`](../concepts/persistence.md), [`Track relationship and custom stats that persist between sessions`](../../recipes/custom-stats.md)

**Showcase example:** `stories/_showcase/wings/characters.ink`, `stories/_showcase/wings/gift_shop.ink`
