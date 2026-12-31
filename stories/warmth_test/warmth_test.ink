/*
CHARACTERS:
  vendor:
    description: A character whose warmth and willingness shift with how you treat them.
    default: sarah_baker_base
    tags: urban, merchant
*/

// ============================================================================
// WARMTH TEST — an OPEN conversation you can keep talking to, while you nudge
// the two relationship axes and a custom axis and watch the tone change.
// ============================================================================
//
// HOW TO USE IT: just talk. This is one infinite conversation — type as much as
// you like and the character keeps answering. The stat-nudge buttons stay
// visible the whole time; click one to move an axis, then keep chatting and hear
// the tone shift on the very next reply. Open the Transparency Pane (Ctrl+D) to
// watch the live standing / willing / tipsy numbers.
//
// It demonstrates BOTH ways a stat colours a character:
//
//  1. BUILT-IN, AUTO-INJECTED (standing + willing).
//     `standing` (how they FEEL about you) and `willing` (how much they'll DO
//     for you) are the two built-in relationship axes, both -100..100. The
//     character's TOML (e.g. characters/sarah_baker_base/character.toml) defines a `[standing]`
//     and `[willing]` LADDER — a line of stage direction per band. The engine
//     resolves the current band and injects it into the prompt EVERY generation,
//     with ZERO wiring in this story. We just move the numbers with # stat:.
//
//  2. CUSTOM, MANUAL (tipsy).
//     `tipsy` is a CUSTOM stat this story invents (floored at 0). Custom axes do
//     NOT get a character-file ladder, so we author their register the manual
//     way: an Ink function maps the number to a note, injected with a $var$ in a
//     # direction_ tag. This is the pattern for any story-specific axis.
//
// Quadrant to explore: standing (dislikes <-> likes) x willing (defies <->
// obeys). Set them independently and feel the four corners.
// ============================================================================


// ---- Story metadata --------------------------------------------------------
VAR _title = "Warmth Test"
VAR _agentic_ink_schema = "2.0"
VAR _description = "Open-ended tuning harness for the standing + willing relationship axes (auto-injected from the character ladder) plus a custom manual axis."
VAR _author = "AgenticStory Team"
VAR _direction = "A relationship tuning sandbox. The character's tone is set entirely by how the player has treated them. Keep replies short."

// Manual register for the CUSTOM `tipsy` axis (built-ins need no such VAR).
VAR vendor_tipsy_note = ""


// ---- Story start -----------------------------------------------------------
You step up to the cart. The vendor looks up.
...
-> chat


// ============================================================================
// CHAT — one open, never-ending conversation. Type freely; the character keeps
// answering in its current register. The nudge buttons stay visible
// (# show_choices: always) so you can move an axis at any moment; each nudge
// re-enters here so the very next line reflects the change.
//
// standing + willing inject automatically from the character's TOML ladder;
// only the custom `tipsy` axis needs the manual $var$ wiring below.
// ============================================================================
=== chat ===
# room: vendor
# speaker: vendor
# type: conversation
# max_exchanges: infinite
# show_choices: always

// CUSTOM axis (manual path): number -> note -> injected as standing direction.
~ vendor_tipsy_note = tipsy_note(stat(vendor, "tipsy"))
# direction_vendor: $vendor_tipsy_note$

# beat: Talk with the player at your cart — greet them, then answer whatever they say and keep the conversation going. Let your standing and willingness toward them set your tone exactly, every single line: warm or cold, eager or grudging.

+ [Nudge: treat them well  (standing +12)]
    # stat: vendor, standing, +12
    -> chat

+ [Nudge: insult them  (standing -15)]
    # stat: vendor, standing, -15
    -> chat

+ [Nudge: win them over  (willing +15)]
    # stat: vendor, willing, +15
    -> chat

+ [Nudge: strong-arm them  (willing -15)]
    # stat: vendor, willing, -15
    -> chat

+ [Nudge: buy them a drink  (tipsy +20, custom)]
    # stat: vendor, tipsy, +20
    -> chat

+ [Reset all axes to 0]
    # stat: vendor, standing, =0
    # stat: vendor, willing, =0
    # stat: vendor, tipsy, =0
    -> chat

+ [Head out]
    -> leave


// ============================================================================
// LEAVE
// ============================================================================
=== leave ===
# speaker: vendor
# max_exchanges: 0
# beat: Say goodbye in a way that matches how they feel about the player and how willing they are — a warm send-off, a cold grunt, or anything between.
...

You head off down the block.
-> END


// ============================================================================
// HELPER — the CUSTOM axis's manual ladder (built-ins don't need this; their
// ladder lives in the character TOML). Number in, a line of direction out.
// Bands are the authorable part — edit freely; keep each return one line, no |.
// ============================================================================
=== function tipsy_note(score) ===
{
    - score < 20:
        ~ return "You are stone sober — sharp, clear-headed, all business."
    - score < 50:
        ~ return "You've had a couple — a little loose and warmer, quicker to laugh."
    - score < 80:
        ~ return "You're properly buzzed — sloppy, over-friendly, losing the thread mid-sentence."
    - else:
        ~ return "You are hammered — slurring, maudlin, saying things you'll regret tomorrow."
}
