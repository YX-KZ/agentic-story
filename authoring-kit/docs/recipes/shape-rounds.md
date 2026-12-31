<!-- keywords: new story, outline, structure first, skeleton, stub, game with rounds, round based, win or lose, score -->

# Sketch a game with rounds before writing dialogue

**Structure first, dialogue second.** A rounds game has moving parts: a
counter, a hub the story returns to, and win/lose conditions. Get those
working with plain placeholder text, play it, and only then add generated
dialogue. The structure pass uses the same conventions as every shape:
one knot per scene, `STUB:` lines instead of dialogue, `[Go to: knot]`
choices, and no `# beat:` yet. See the [linear shape](shape-linear.md)
for why.

## One way this shape can look

Setup explains the rules once:

<!-- snippet: recipe_shape_rounds#setup -->
```ink
=== setup ===
STUB: setup — the host explains the rules. Three rounds; win two to take the prize.
+ [Go to: round_start] -> round_start
```

Each round bumps a counter, branches on the outcome, and comes back to a
score check. `+` choices because these knots are revisited every round:

<!-- snippet: recipe_shape_rounds#round_loop -->
```ink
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
```

The counters (`VAR round = 0`, `VAR wins = 0`, `VAR rounds_total = 3`) are
declared at the top of the file. `{round}` in a STUB line shows the live
value while you play, which is the quickest way to see that the counting
works.

Logic knots route to the ending:

<!-- snippet: recipe_shape_rounds#endings -->
```ink
=== game_over ===
{ wins >= 2: -> victory }
-> defeat

=== victory ===
STUB: victory — the player wins {wins} of {rounds_total}. The host hands over the prize.
-> END

=== defeat ===
STUB: defeat — only {wins} win(s). The host offers a consolation line.
-> END
```

This is an example, not a template. Your rounds might be timed, scored by
the LLM, or decided by what the player types. Those come in the dialogue
pass (see [timed challenge](timed-challenge.md),
[LLM-scored persuasion](llm-scored-persuasion.md),
[route typed input](route-typed-input.md)). The structure only needs a
`[Go to: …]` choice per outcome.

## Play it, then add the dialogue

1. Run the checker. A structure pass passes `--strict`; the report ends
   with how many `STUB:` lines remain (not an error).
2. Play it in the app: win every round, lose every round, then mix. Do the
   counters and endings come out right?
3. Replace STUBs **one scene at a time**, checking after each. Keep the
   round hub free of `# beat:`: a beat in a scene the player revisits costs
   a tap and a fresh generation every round (see
   [revisitable hub](revisitable-hub.md)).

**See also:** [open chat](shape-open-chat.md),
[diagnostics/once-only-choice-loop](../diagnostics/once-only-choice-loop.md).
