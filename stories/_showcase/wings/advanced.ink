// THE INK GALLERY — wings/advanced.ink
// One wing of the showcase. The main file (_showcase.ink) INCLUDEs this file;
// its knots can be reached from every other file, and it can reach theirs.

// ============================================================================
// SECTION 9: ADVANCED WING - Functions and Tunnels
// Features: Ink functions with ~ return, ~ temp in functions,
//           tunnels (-> tunnel ->)
// ============================================================================

=== wing_advanced ===

{ not visited_advanced:
    ~ visited_advanced = true
    ~ wings_visited = wings_visited + 1
    ~ badges += advanced_badge
}

// scene: "Advanced Wing - Functions and Tunnels"
# speaker: guide
# max_exchanges: 0
# beat: Welcome to the Advanced Wing. This wing covers two powerful Ink features: functions (reusable calculations) and tunnels (detours that return). These are power-user tools for complex stories.
...

-> funcs_demo

// ----------------------------------------------------------------------------
// Stitch: Functions Demo
// Features: Ink functions, ~ return, ~ temp in functions
// ----------------------------------------------------------------------------

= funcs_demo
// NOTE: this stitch cannot be named "functions_demo" — inkjs's StitchDeclaration
// parser greedy-matches the literal "function" prefix as the function keyword,
// turning "= functions_demo" into a function-stitch named "s_demo" and rejecting
// any choices/diverts inside it. The bad-knot-name lint catches it:
// authoring-kit/docs/diagnostics/bad-knot-name.md.
// scene: "Exhibit: Ink Functions"

# speaker: guide
# max_exchanges: 0
# beat: Explain Ink functions. They're like mini-programs that take input and return a result. Useful for calculations, scoring, or any logic you want to reuse. You're about to call a function that calculates a bonus score.
...

// CALLING AN INK FUNCTION:
~ temp base_score = 5
~ temp bonus = score_bonus(base_score)
// score_bonus() is defined below as a knot-level function.
// It takes base_score as input and returns a calculated bonus.

Base score: {base_score}. Bonus: {bonus}. Total: {base_score + bonus}.
// Functions can be used anywhere you'd use a value.

...
+ [See tunnels] -> tunnels_demo
+ [Back to hub] -> hub

// ----------------------------------------------------------------------------
// Stitch: Tunnels Demo
// Features: -> tunnel -> (call-and-return)
// ----------------------------------------------------------------------------

= tunnels_demo
// scene: "Exhibit: Ink Tunnels"

# speaker: guide
# max_exchanges: 0
# beat: Explain tunnels. A tunnel is a temporary detour - the story goes somewhere, does something, then RETURNS to where it left off. It's like calling a function but for narrative passages. You're about to take them on a brief aside that returns here.
...

Before the tunnel...
-> aside ->
// -> knot -> is the TUNNEL syntax.
// The story diverts to "aside", runs its content, then RETURNS here.
// The ->-> at the end of the aside is what triggers the return.
...and we're back from the tunnel! The story continued exactly where it left off.

...
+ [See how a story chooses its model] -> model_room
+ [Return to hub] -> hub

// ----------------------------------------------------------------------------
// Stitch: Model Room
// Features: VAR _llm_url, VAR _llm_sha256 (story metadata, read at launch)
// This is a STATIC PROSE room after the opening beat — every line below is
// authored text, so it costs one tap per piece and never calls the LLM.
// ----------------------------------------------------------------------------

= model_room
// scene: "Exhibit: The Model Room"

# speaker: guide
# max_exchanges: 0
# beat: Explain that this very story told the app which language model to load, using one line of metadata at the top of the file. Note that the voice they are hearing right now came from that model.
...

The plaque reads: one line, up top, before any knot.
...
[[VAR _llm_url]] = "huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF"
...
Note what is missing from the front of it: the scheme. Ink ends a line at the first double slash it sees — even inside quotes — so a pasted link gets cut down to the word [[https]] and a colon, and the story refuses to compile. Drop the scheme; the app puts it back.
...
Note also what else is missing: a filename. That address is a shelf, not a book. The author named the family and left the size alone, because the size is not theirs to know — a model that runs beautifully on the machine a story was written on may not start at all on yours.
...
So the app reads the shelf. It works out how much memory this machine will really give a model — not how much is installed, which is a different and more flattering number — and takes the largest version that will run here. It also knows what it has watched load before, and will not recommend again something it has already watched fail.
...
An author who needs one exact build can still name the file instead, and add [[_llm_sha256]], the fingerprint of that one file. Then the app recognises it under any name and tells you plainly when yours is a different build. A fingerprint cannot describe a shelf, so the two go together or not at all.
...
Missing entirely, and you are offered the download — with tickboxes for the extras that shelf happens to carry: sight, for describing your own photographs, and a small companion model that guesses ahead so replies arrive sooner. Different family than the author named — a Qwen where this story expects a Gemma — and you are told once, and you choose. Right-click a story in the launcher to take that choice back.
...
One line. Which quantization fits your machine, how the memory is divided, how many characters can hold cache at once — none of that belongs to the author. It belongs to the room you are standing in.

...
+ [Return to hub] -> hub


// ============================================================================
// UTILITY KNOTS - Functions and tunnel targets
// These are defined at the top level (not inside other knots).
// ============================================================================

// ----------------------------------------------------------------------------
// Ink Function: score_bonus
// Features: === function declaration, ~ return, ~ temp inside functions
// ----------------------------------------------------------------------------

=== function score_bonus(base) ===
// This is an INK FUNCTION definition.
// Functions are knots declared with the "function" keyword.
// They take parameters and return values via ~ return.
// They CANNOT contain any printed text - only logic.

~ temp multiplier = 2
// ~ temp creates a temporary variable that only exists inside this function.
// It's automatically cleaned up when the function returns.

~ temp result = base * multiplier
// Calculate the bonus: base score times multiplier.

~ return result
// ~ return exits the function and sends the result back to the caller.
// The caller receives this value: ~ bonus = score_bonus(5) sets bonus to 10.

// ----------------------------------------------------------------------------
// Tunnel Target: aside
// Features: ->-> (return from tunnel)
// ----------------------------------------------------------------------------

=== aside ===
// This knot is used as a TUNNEL TARGET.
// When called with -> aside ->, the story comes here, runs the content,
// then returns to where it was called from.

# speaker: guide
# max_exchanges: 0
# beat: This is a tunnel aside. You've temporarily left the main exhibit. Look around - there's a small display case with a note that says "Tunnels always return to sender." Comment on it and say you should head back.
...

->->
// ->-> is the TUNNEL RETURN operator.
// It sends the story back to the exact point after the tunnel call.
// Think of it like a "return" statement for narrative passages.
// Without this, the story would be stuck here with nowhere to go.
