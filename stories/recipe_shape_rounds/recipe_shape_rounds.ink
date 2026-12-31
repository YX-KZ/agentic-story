// Recipe fixture: "Sketch a game with rounds before writing dialogue."
// Source of authoring-kit/docs/recipes/shape-rounds.md.
// Teaches: the structure pass for a round loop — setup, a round hub the
// story returns to, one knot per round outcome, a counter VAR that decides
// when the game is over, and win/lose endings. STUB: placeholder prose, no
// # beat: yet; + choices because the hub is revisited every round.

/*
CHARACTERS:
  host:
    description: The host who runs the game.
*/

VAR _title = "Recipe: Rounds Game Structure"
VAR _agentic_ink_schema = "2.0"

VAR round = 0
VAR wins = 0
VAR rounds_total = 3

-> setup

// snippet: setup
=== setup ===
STUB: setup — the host explains the rules. Three rounds; win two to take the prize.
+ [Go to: round_start] -> round_start
// end-snippet

// snippet: round_loop
=== round_start ===
~ round = round + 1
STUB: round_start — round {round} of {rounds_total}. The host sets up the challenge.
+ [Go to: round_won] -> round_won
+ [Go to: round_lost] -> round_lost

=== round_won ===
~ wins = wins + 1
STUB: round_won — the player takes round {round}. Wins so far: {wins}.
-> check_score

=== round_lost ===
STUB: round_lost — the player drops round {round}. Wins so far: {wins}.
-> check_score

=== check_score ===
{ round >= rounds_total: -> game_over }
+ [Go to: round_start] -> round_start
// end-snippet

// snippet: endings
=== game_over ===
{ wins >= 2: -> victory }
-> defeat

=== victory ===
STUB: victory — the player wins {wins} of {rounds_total}. The host hands over the prize.
-> END

=== defeat ===
STUB: defeat — only {wins} win(s). The host offers a consolation line.
-> END
// end-snippet
