// THE INK GALLERY — wings/characters.ink
// One wing of the showcase. The main file (_showcase.ink) INCLUDEs this file;
// its knots can be reached from every other file, and it can reach theirs.

// ============================================================================
// SECTION 5: CHARACTERS WING - Relationships and Stats
// Features: # stat (built-in AND custom stats), standing()/stat() in
//           conditionals, standing-gated branching, multiple speakers, $var$ in beats
// ============================================================================

=== wing_characters ===

{ not visited_characters:
    ~ visited_characters = true
    ~ wings_visited = wings_visited + 1
    ~ badges += characters_badge
}

# speaker: guide
# max_exchanges: 0
// scene: "Characters Wing - Relationships"
# beat: Welcome them to the Characters Wing. Here they'll meet two characters and see how their choices affect relationships. Standing — how a character feels about you — goes up with kindness, down with rudeness, and the story branches differently based on relationship state.
...

-> meet_vale

// ----------------------------------------------------------------------------
// Stitch: Meet Vale
// Features: # stat, multiple speakers
// ----------------------------------------------------------------------------

= meet_vale
// scene: "Meet the Detective"
// SECRET CAST: this slot is `cast: story` + `secret: true` in the CHARACTERS
// block, so on the launcher's cast screen it sat behind a spoiler warning.
// Secret HIDES a slot but never LOCKS it — a visitor who peeked could have
// recast anyone here. That's why everything below says {detective} (the
// bound character's display name) instead of "Vale": the text holds up
// whoever plays the part. The beat lets the character explain the gate.

# speaker: detective
# media: case_files_00005_.jpeg
# max_exchanges: 0
# beat: Greet the visitor as the curator of the Characters Wing. Mention, a little wryly, that you were one of the gallery's secret cast — on the cast screen your row sat behind a spoiler warning, so they only saw who plays you if they chose to peek, and if they did they could have cast anyone at all in your place. Then ask if they'd like to hear about the relationship system. You're in a good mood today.
...

// NARRATOR EXPLAINER - unquoted prose renders as nameless narration. It sits
// in its own segment (after the beat's `...`), so it shows with the buttons
// and costs no extra tap. Every number here must match a # stat: tag below.
Each button below changes one of {detective}'s stats, and its label shows which stat and by how much.

Standing is how a character feels about you, from -100 to +100. The change is saved to {detective}'s state file the moment you press, so it is still there the next time you play.

Press Ctrl+D to open the Transparency Pane and click the State tab to review changes.

Hover over a stat to see its reads and writes spelled out. Pressing a button below is a write. When the end of this wing checks how {detective} feels about you, that is a read.

* [Your museum is impressive, {detective} (+10 standing)]
    # stat: detective, standing, +10
    [{detective}'s standing was raised by 10.]
    ...
    // The bracketed narrator line confirms the write right away; the `...`
    // lets the player read it before the detective reacts.
    // # stat: <slot>, <stat_name>, <delta> modifies a character stat.
    // ORDER MATTERS: the character SLOT comes first, then the stat name, then
    // the delta (+N, -N, =N, +2d6, or +ran(1,10)). This is the ONE and only
    // way to change a stat.
    // Goes through the Bridge API: processStatTag() -> Rust backend -> saves to disk.
    // The Transparency Pane shows this change in real-time.

    # speaker: detective
    # max_exchanges: 0
    # beat: Flattered by the compliment. Thank them genuinely. Mention you've put a lot of work into curating these exhibits.
    ...
    -> meet_sarah

* [This wing seems boring (-10 standing)]
    # stat: detective, standing, -10
    [{detective}'s standing was lowered by 10.]
    ...
    // Negative standing change - the detective likes you less.

    # speaker: detective
    # max_exchanges: 0
    # beat: A bit stung by that. Keep it professional but cool. "Well, perhaps the exhibits will change your mind."
    ...
    -> meet_sarah

* [Tell me about character stats (+3 standing)]
    # stat: detective, standing, +3
    [{detective}'s standing was raised by 3.]
    ...
    // Small positive boost for showing interest.

    # speaker: detective
    # max_exchanges: 0
    # beat: Happy to explain. Characters have standing (how they feel about you), willing (how readily they do what you ask), and familiar (how many times you've met), plus behavioral traits. Your choices in conversation shift these numbers, which changes how characters respond to you.
    ...
    -> meet_sarah

// ----------------------------------------------------------------------------
// Stitch: Meet Sarah
// Features: $var$ substitution in beats, # stat with different characters
// ----------------------------------------------------------------------------

= meet_sarah
// scene: "Meet Sarah (Preview)"

~ clear_media()
// Same knot, new speaker: the detective's sticky picture from meet_vale would
// stay up over the vendor's lines, so take it down here.
# speaker: vendor
# max_exchanges: 0
# beat: The visitor wandered into your area. You're setting up the gift shop but it's not open yet. Tell them to come back after they've explored more wings. You've visited $wings_visited$ wings so far. Be casual and street-smart about it.
// $wings_visited$ substitutes the variable value INTO THE BEAT TAG.
// Remember: $var$ for tags/beats, {var} for regular Ink text.
...

# stat: vendor, standing, +3
// Small standing boost just for visiting Sarah.

# stat: vendor, curiosity, +5
// CUSTOM STAT: "curiosity" is not a built-in (standing/willing/familiar) —
// you can invent any stat name and it just works. It persists on the character
// (user-owned characters only) and is read back with stat(slot, "name") below.
// Custom stats floor at 0 (can't go negative); built-ins span -100..100.

-> standing_check

// ----------------------------------------------------------------------------
// Stitch: Standing Check
// Features: standing() function in conditionals, standing-gated branching
// ----------------------------------------------------------------------------

= standing_check
// scene: "Standing Report"

// STANDING QUERY FUNCTION - Check a character's current standing value.
// standing(character_name) returns the current standing score (-100 to +100).
// This is an auto-injected function - no EXTERNAL declaration needed.

{ standing(detective) > 5:
    // STANDING-GATED BRANCH - This content only appears if standing is high enough.
    {detective} gives you a warm nod as you leave the Characters Wing.
- else:
    { standing(detective) < 0:
        {detective} watches you leave with a cool expression.
    - else:
        {detective} gives you a polite nod as you leave.
    }
}

[Standing Report - {detective}: {standing(detective) > 0:Positive|Neutral or below}]

// CUSTOM STAT READ-BACK - stat(slot, "name") reads any stat, built-in or custom.
// The stat NAME is a quoted string; the slot is the bare character variable.
[{vendor}'s curiosity about you: {stat(vendor, "curiosity")}]

...
+ [Return to hub] -> hub
