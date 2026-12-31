// Recipe fixture: "Ask the player their name, store it, and have characters
// remember it." Source of the snippets in
// authoring-kit/docs/recipes/capture-player-name.md.
// Teaches: # input_var: capture, the _player_name identity VAR,
// # memory_event: (cross-session salient memory), # memory_recall: event.
/*
CHARACTERS:
  host:
    description: The keeper of the guest book at a small inn.
    tags: attentive, formal
*/

VAR _title = "Recipe: Capture the Player's Name"
VAR _agentic_ink_schema = "2.0"

// snippet: declare_vars
VAR _player_name = ""
VAR player_name_input = ""
// end-snippet

-> ask_name

// snippet: ask_name
=== ask_name ===
# speaker: host
# max_exchanges: 12
# after_exchanges: 1 -> record_name
# show_choices: always
# input_var: player_name_input
# beat: Ask the guest for their name so you can enter it in the guest book.

+ [Stay anonymous] -> anonymous_guest
// end-snippet

// snippet: record_name
=== record_name ===
{ player_name_input == "":
    -> anonymous_guest
}
~ _player_name = player_name_input
# memory_event: The player introduced themselves as $player_name_input$ and signed the guest book.
-> greet_by_name
// end-snippet

// snippet: greet_by_name
=== greet_by_name ===
# speaker: host
# max_exchanges: 0
# beat: Greet the guest by name now that they have signed the book.
...
-> next_visit
// end-snippet

=== anonymous_guest ===
# speaker: host
# max_exchanges: 0
# beat: Accept that the guest prefers to stay anonymous; stay gracious.
...
-> next_visit

// snippet: recall_name
=== next_visit ===
# speaker: host
# memory_recall: event
# max_exchanges: 0
# beat: If you remember this guest signing the book before, welcome them back by what you remember. If you have no memory of them, greet them as a new face.
...
-> END
// end-snippet
