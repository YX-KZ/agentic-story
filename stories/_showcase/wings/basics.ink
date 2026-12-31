// THE INK GALLERY — wings/basics.ink
// One wing of the showcase. The main file (_showcase.ink) INCLUDEs this file;
// its knots can be reached from every other file, and it can reach theirs.

// ============================================================================
// SECTION 3: BASICS WING - Ink Fundamentals
// Features: Stitches, stitch diverts, choices (single-use vs sticky),
//           variables, temp vars, RANDOM, arithmetic, CONST, conditionals,
//           nested conditionals, text sequences, LIST membership
// ============================================================================

=== wing_basics ===
// This knot contains multiple STITCHES (sub-scenes).
// Stitches are defined with = name (single equals, no ===).
// They're like chapters within a scene.

// Mark this wing as visited (only once)
{ not visited_basics:
    ~ visited_basics = true
    ~ wings_visited = wings_visited + 1
    ~ badges += basics_badge
    // ~ badges += item adds an item to a LIST variable.
    // LIST items track set membership (like flags or badges).
}

# speaker: guide
# max_exchanges: 0
// scene: "Basics Wing - Ink Fundamentals"
// Comment labels like the one above are a handy way to name scenes for
// yourself while writing. (Scene = knot; see the authoring conventions.)

# beat: Welcome them to the Basics Wing. This wing covers the building blocks of Ink: text flow, choices, variables, and conditionals. Start with text and flow.
...

-> wing_basics.text_and_flow
// -> knot.stitch navigates to a specific stitch within a knot.
// You can also just write -> text_and_flow when already inside wing_basics.

// ----------------------------------------------------------------------------
// Stitch: Text and Flow
// Features: Text sequences ({a|b|c}, {&cycle}, {~shuffle}, {!once-only}), ...
// ----------------------------------------------------------------------------

= text_and_flow
// = defines a STITCH - a sub-section within the current knot.

# speaker: guide
// No # beat: here. The Ink prose below
// (the {&...|...} cycling demo) IS the exhibit. Pairing it with an LLM
// beat would cause streamText to clobber the LLM dialogue when the prose
// renders. Wing-level welcome (wing_basics) already greets the player.

// TEXT SEQUENCES - These change each time the line is reached.

// SEQUENCE (plays in order, sticks on last):
The display reads: "{&Welcome!|Hello again!|You keep coming back!|Okay, you really like this exhibit.}"
// {&a|b|c|d} is a CYCLING sequence - it loops back to the start after the last item.

// SHUFFLE (random order each time):
The fortune cookie says: "{~You will find what you seek|The path ahead is clear|Beware of overconfidence|An unexpected friend awaits}"
// {~a|b|c} picks one at RANDOM each time. Different every visit.

// ONCE-ONLY (each item shows once, then nothing):
{!This is your first time here.|This is your second visit.|Third time's the charm.|}{!||}
// {!a|b|c} shows each item once in order. After all are used, shows nothing.

...

+ [See the choices exhibit] -> choices_demo
+ [Skip to variables] -> variables_demo
+ [Back to hub] -> hub

// ----------------------------------------------------------------------------
// Stitch: Choices Demo
// Features: * single-use, + sticky, [bracketed] suppression, -> diverts
// ----------------------------------------------------------------------------

= choices_demo

# speaker: guide
// No # beat: here.
// Every choice in this stitch diverts back to choices_demo itself, so a beat
// here would regenerate on every re-entry and clobber the per-choice prose
// ("This option vanished...") via streamText. Wing-level welcome introduces
// the exhibit; the prose inside each branch carries the teaching content.

// SINGLE-USE CHOICES (* asterisk) - disappear after being selected:
* [Pick me once - I'll disappear!]
    // [Brackets] SUPPRESS the choice text from appearing in the narrative.
    // Without brackets: choice text appears as spoken/narrated text.
    // With brackets: only shown as a button, not in the story text.
    This option vanished from the menu after you picked it.
    -> choices_demo

* [I also disappear after one pick]
    Gone! One-time choices are great for irreversible decisions.
    -> choices_demo

// STICKY CHOICES (+ plus) - remain available for re-selection:
+ [I'm sticky - pick me again and again]
    This option stays in the menu. Sticky choices are useful for menus and hubs.
    -> choices_demo

+ [Continue to variables] -> variables_demo
+ [Back to hub] -> hub

// ----------------------------------------------------------------------------
// Stitch: Variables Demo
// Features: ~ var = expression, ~ temp, RANDOM, arithmetic, CONST, LIST checks
// ----------------------------------------------------------------------------

= variables_demo

# speaker: guide
// No # beat: — the prose below is the demo
// (lucky_number, math results, CONST reference, LIST membership). Adding an
// LLM beat would race against streamText and the prose would clobber it.

// LOGIC LINES start with ~ (tilde). They execute code without printing.
~ temp lucky_number = RANDOM(1, 100)
// ~ temp creates a TEMPORARY variable - it only exists in this stitch.
// RANDOM(min, max) generates a random integer between min and max (inclusive).
// This is built into Ink - no EXTERNAL declaration needed.

Your lucky number is: {lucky_number}
// {lucky_number} prints the variable value in the narrative text.

// ARITHMETIC - Standard math operators work in Ink:
~ temp doubled = lucky_number * 2
~ temp halved = lucky_number / 2
~ temp remainder = lucky_number % 7
// % is modulo (remainder after division).

Doubled: {doubled}. Halved: {halved}. Mod 7: {remainder}.

// CONST usage - reference the constant we declared in the preamble:
The museum has {MAX_WINGS} wings to explore.
// Constants are great for values referenced in multiple places.

// LIST membership check:
{ badges ? basics_badge:
    You already have the Basics Badge!
// { list ? item: } checks if the list contains that item.
// This is how you check flags, inventory items, achievements, etc.
}

...
+ [See the conditionals exhibit] -> conditionals_demo
+ [Back to hub] -> hub

// ----------------------------------------------------------------------------
// Stitch: Conditionals Demo
// Features: Simple branch, if/else, nested conditionals, comparisons
// ----------------------------------------------------------------------------

= conditionals_demo

# speaker: guide
// No # beat: — the conditional prose below
// IS the demo. An LLM beat would be wiped by streamText when the conditional
// branches render.

// SIMPLE CONDITIONAL - branch based on a boolean:
{ visited_dialogue:
    You've already visited the Dialogue Wing - nice!
    // This line only appears if visited_dialogue is true.
- else:
    You haven't visited the Dialogue Wing yet.
    // - else: provides the alternative path.
}

// COMPARISON OPERATORS: >, <, >=, <=, ==, !=
{ wings_visited > 3:
    You're making great progress through the museum!
- else:
    { wings_visited > 0:
        // NESTED CONDITIONALS - conditionals inside conditionals.
        // Indent for readability, but Ink doesn't require it.
        You've started exploring. Keep going!
    - else:
        This is the first wing you're visiting.
    }
}

// VARIABLE MATH IN CONDITIONALS:
~ temp roll = RANDOM(1, 6)
~ temp bonus = wings_visited
~ temp total = roll + bonus

You rolled a {roll} + {bonus} bonus = {total} total.
{ total >= 8:
    Critical success! The exhibit glows with approval.
- else:
    { total >= 4:
        Decent roll. The exhibit nods.
    - else:
        Low roll. The exhibit shrugs.
    }
}

...
+ [Return to hub]
    -> hub
+ [Visit another wing]
    -> hub
