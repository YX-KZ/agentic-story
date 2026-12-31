// Recipe fixture: "Track relationship and custom stats that persist between
// sessions." Source of authoring-kit/docs/recipes/custom-stats.md.
// Teaches: # stat: deltas (slot FIRST, then stat name, then delta),
// stat()/standing() reads, custom stats, and STORY_STAT counters +
// achievements (the story-scoped persistence layer).

/*
CHARACTERS:
  blacksmith:
    description: A blacksmith who warms up to reliable customers.
    tags: gruff, fair
*/

VAR _title = "Recipe: Custom Stats"
VAR _agentic_ink_schema = "2.0"

// snippet: story_stat_declarations
STORY_STAT orders_completed = 0
// end-snippet

-> forge

// snippet: stat_writes
=== forge ===
# speaker: blacksmith
# max_exchanges: 0
# stat: blacksmith, standing, +5
# stat: blacksmith, trust, +1
# beat: Thank the customer for settling last week's bill in full.
...
-> counter_talk
// end-snippet

// snippet: stat_reads
=== counter_talk ===
{ standing(blacksmith) > 20:
    -> trusted_customer
}
-> new_customer
// end-snippet

=== trusted_customer ===
# speaker: blacksmith
# max_exchanges: 0
# beat: Offer the good steel you keep under the counter for regulars.
...
-> order_done

=== new_customer ===
# speaker: blacksmith
# max_exchanges: 0
# beat: Stay polite but stick to the standard stock for now.
...
-> order_done

// snippet: story_stat_ops
=== order_done ===
~ STORY_STAT.increment("orders_completed")
{ STORY_STAT.orders_completed == 1:
    ~ STORY_STAT.unlock("first_order")
}
The order is logged in the ledger.
-> END
// end-snippet
