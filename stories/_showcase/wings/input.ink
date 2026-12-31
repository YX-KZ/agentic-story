// THE INK GALLERY — wings/input.ink
// One wing of the showcase. The main file (_showcase.ink) INCLUDEs this file;
// its knots can be reached from every other file, and it can reach theirs.

// ============================================================================
// SECTION 7: INPUT WING - Player Text Capture
// Features: dialogue_text(), {var} after capture, $var$ in beats after
//           capture, empty input handling, persistent text STORY_STAT
// ============================================================================

=== wing_input ===

{ not visited_input:
    ~ visited_input = true
    ~ wings_visited = wings_visited + 1
    ~ badges += input_badge
}

// scene: "Input Wing - Player Text Capture"
# speaker: guide
# max_exchanges: 0
# beat: Welcome them to the Input Wing. Here they'll see how the story can capture what the player types and use it later — in text, in your lines, and even in a later session.
...

-> text_capture

// ----------------------------------------------------------------------------
// Stitch: Text Capture
// Features: dialogue_text(), {var} in text, $var$ in beats, empty handling
// ----------------------------------------------------------------------------

= text_capture
// scene: "Exhibit: Text Capture"

// RETURNING VISITORS skip the ask entirely: visitor_name is a persistent TEXT
// stat (declared with a quoted default at the top of the file), so a name
// stored in a PAST SESSION is still here. This is the "ask once, remember
// until cleared" pattern — the string twin of the lifetime counters.
{ STORY_STAT.visitor_name != "": -> returning_visitor }

// dialogue_text() shows a text input and CAPTURES what the player types.
// The return value is stored in a variable.
~ player_name = dialogue_text("What's your name, visitor?")
// After this line, player_name contains whatever the player typed.

// EMPTY INPUT HANDLING - Always check for empty responses:
{ player_name == "":
    ~ player_name = "Mystery Guest"
    // If the player submits empty text, provide a fallback.
    // Without this check, the story might say "Welcome, !"
}

// PERSIST IT (Agentic Ink 1.4): store the string in the STORY_STAT so future
// sessions greet the visitor by name (see returning_visitor below).
~ STORY_STAT.set("visitor_name", player_name)

// USE CAPTURED TEXT IN REGULAR INK TEXT with {var}:
Welcome, {player_name}! Your name has been recorded.

...
// Pause split. Without this ..., the LLM
// beat below would generate, then streamText would wipe its output when
// the {var} prose above re-streams at the same pause point.

// USE CAPTURED TEXT IN BEAT TAGS with $var$:
# speaker: guide
# max_exchanges: 0
# beat: Greet $player_name$ by name. Tell them their name has been stored in a variable and will be used throughout the rest of the story. Mention that the $var$ syntax is used inside tags, while curly braces are used in regular text.
...

+ [Back to hub] -> hub

// ----------------------------------------------------------------------------
// Stitch: Returning Visitor (string STORY_STAT payoff, Agentic Ink 1.4)
// Features: persistent text read-back, clearing via .set("name", "")
// ----------------------------------------------------------------------------

= returning_visitor
// Read the persisted string back into the session VAR so the rest of the
// tour keeps using {player_name} exactly as the first-time path does.
~ player_name = STORY_STAT.visitor_name

The ledger already has your name from a past visit: {player_name}.
...

# speaker: guide
# max_exchanges: 0
# beat: Greet $player_name$ BY NAME as a returning visitor. Their name came back from a persistent string story stat written in an earlier session — marvel briefly that the gallery never forgets, and mention they can ask to be forgotten.
...

// CLEARING: setting a text stat to "" is the cleared state — the next
// session's guard reads it as empty and asks for the name again.
* [Ask the gallery to forget my name]
    ~ STORY_STAT.set("visitor_name", "")
    ~ player_name = ""
    A page tears out of the ledger. The gallery no longer knows your name.
    ...
    -> text_capture
+ [Back to hub] -> hub
