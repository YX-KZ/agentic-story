// THE INK GALLERY — wings/memory.ink
// One wing of the showcase. The main file (_showcase.ink) INCLUDEs this file;
// its knots can be reached from every other file, and it can reach theirs.

// ============================================================================
// SECTION 1b: MEMORY WING - Salient Memories
// Features: # input_var (capture typed input into a VAR),
//           # after_exchanges (hard-cut the moment the player speaks),
//           # memory_event ($var$-expandable authored salient memory),
//           conditional tags, a confirm step before an irreversible write
//
// THE LOOP THIS DEMONSTRATES: the player types a note -> # input_var:
// captures it into `memory_note` -> the guide reads it back -> "Stamp it in"
// -> # memory_event: stamps it into the story's salient memory -> NEXT
// session, the start knot's # memory_recall: digs it back up and the guide
// quotes it in the welcome. One full round trip of authored, cross-session
// memory.
// ============================================================================

=== wing_memory ===
// scene: "Memory Wing"
{ not visited_memory:
    ~ visited_memory = true
    ~ wings_visited = wings_visited + 1
}
-> memory_desk
// Logic-only entry knot: counts the visit, then hands off to the desk. The
// desk is its own knot so "Write something else" can loop back to it without
// re-counting the wing.

=== memory_desk ===
// CONTRAST WORTH KNOWING: at this desk the guide may casually reference old
// chats (tea, timers…) — that's the 🧠 background channel adding character.
// The 📌 director's recall you saw wired into `start` is the OTHER channel:
// one specific memory, pinned verbatim, that the line is ABOUT.
# speaker: guide
# max_exchanges: 3
# after_exchanges: 1 -> memory_desk_confirm
// A PARKED conversation (authoring-kit/docs/recipes/route-typed-input.md): max_exchanges above the
// cut count keeps the input open, and # after_exchanges: 1 hard-cuts to the
// confirm knot the moment the player's line lands — before any reply
// generates — so the guide's next line IS the read-back of what they typed.

# show_choices: always
// Only ONE choice lives here — Skip — and it is always visible, so a visitor
// who doesn't want to type can walk straight past the desk. "Stamp it in"
// deliberately does NOT live here: a stamp button next to the input box gets
// clicked instead of Send, stamping an empty note while the typed one sits
// unsent. Stamping appears only in the confirm knot, after they've spoken.

# input_var: memory_note
// # input_var: names an Ink VAR that ALSO receives the player's next typed
// input, raw. The text still goes to the guide as normal dialogue — this
// just tees a copy into `memory_note` for the confirm and stamp knots below.

# beat: You are at the gallery's Memory Desk. Explain the deal plainly: whatever the visitor types next, you will remember on their next visit — word for word. Ask them what one thing they want you to remember. The odder the note, the easier it is to spot when it comes back.

+ [Skip — leave the ledger blank] -> hub

=== memory_desk_confirm ===
// Reached only through the hard cut above, so memory_note always holds the
// line the player just sent. $memory_note$ expands here (not in the desk
// knot) because tag values expand when THIS knot's tags are parsed — after
// the capture wrote the VAR.
# speaker: guide
# max_exchanges: 0
# beat: The visitor just asked you to remember this note: "$memory_note$". Read it back to them word for word, then ask whether you should stamp it into the ledger exactly like that.

+ [Stamp it in] -> memory_desk_stamp
+ [Write something else] -> memory_desk
+ [Skip — leave the ledger blank] -> hub

=== memory_desk_stamp ===
# room: guide
// # room: names who WITNESSES what happens in this knot. A memory event is
// written to the story's memory and to every witness's own memory file; a
// prose-only knot has no # speaker:, so without this line the guide would
// not be in the room and the stamp would land in the story store alone —
// fine for the inline guide, invisible to a library character cast into
// the slot. (A character cast in LATER still won't remember earlier notes:
// they weren't there. That is the memory system working as designed.)

// Tags can live inside conditionals — the # memory_event: below only fires
// when the player actually typed something.
{ memory_note != "":
    # memory_event: At the Memory Desk, the visitor asked the guide to remember this note for their next visit: "$memory_note$"
    // ^ THE tag this exhibit exists for. An authored salient memory, written
    // the moment it happens, in third person, $var$-expanded. It is stored
    // in the story's memory and in every # room: character's own memory
    // file, is immediately searchable, and never fades with recency. On the
    // next visit, the start knot's # memory_recall: pulls exactly this back.
    The clerk stamps your note into the gallery ledger: "{memory_note}"
- else:
    The ledger page stays blank — you never told the guide what to keep.
}
The guide tucks the ledger under the desk. Next visit, it opens again.
...
-> hub
