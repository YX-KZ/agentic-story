<!-- keywords: relationship points, friendship stat, custom stat, persistent counter, stats survive restart -->

# Track relationship and custom stats that persist between sessions

Two persistence layers, both automatic once written: **character stats**
(per character — relationship, plus any custom stat you invent) and
**STORY_STAT** (per story — lifetime counters, achievements). Plain `VAR`s
reset every session; these do not.

## Character stats — write with `# stat:`

Order is character slot FIRST, then stat name, then delta. Built-ins
`standing` and `willing` run −100..100; any other name (here `trust`)
becomes a custom stat automatically:

<!-- snippet: recipe_stats#stat_writes -->
```ink
=== forge ===
# speaker: blacksmith
# max_exchanges: 0
# stat: blacksmith, standing, +5
# stat: blacksmith, trust, +1
# beat: Thank the customer for settling last week's bill in full.
...
-> counter_talk
```

## Read with `standing()` / `stat()`

<!-- snippet: recipe_stats#stat_reads -->
```ink
=== counter_talk ===
{ standing(blacksmith) > 20:
    -> trusted_customer
}
-> new_customer
```

## STORY_STAT — story-scoped counters and achievements

Declared at the top of the file:

<!-- snippet: recipe_stats#story_stat_declarations -->
```ink
STORY_STAT orders_completed = 0
```

<!-- snippet: recipe_stats#story_stat_ops -->
```ink
=== order_done ===
~ STORY_STAT.increment("orders_completed")
{ STORY_STAT.orders_completed == 1:
    ~ STORY_STAT.unlock("first_order")
}
The order is logged in the ledger.
-> END
```

A quoted default (`STORY_STAT nickname = ""`) makes a persistent TEXT stat
instead — use `.set` to write it, never arithmetic.

**See also:** [`# stat:`](../reference/tags/stat.md),
[what persists between sessions](../reference/concepts/persistence.md).
