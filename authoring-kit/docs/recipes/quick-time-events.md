<!-- keywords: quick time event, reaction challenge, press button fast, action sequence -->

# Add press-the-button quick-time events

QTEs are function calls: the story pauses, the player performs the input,
and the result lands in `qte_success` (auto-declared — never write `VAR`
for it). Fail targets are BARE stitch names — never put `->` inside a
string argument.

## A reaction prompt

`~ qte_prompt(action, seconds, fail_target)` — on failure the story diverts
to the target; on success it continues:

<!-- snippet: recipe_qte#qte_prompt -->
```ink
=== first_pass ===
# qte_attempts: 2
The duelist lunges without warning.
~ qte_prompt("dodge", 3, "hit_taken")
-> riposte
```

## Branch on the result

<!-- snippet: recipe_qte#qte_result -->
```ink
=== riposte ===
{ qte_success:
    -> clean_dodge
}
-> hit_taken
```

## A mash challenge

`~ qte_mash(button, target_presses, seconds, fail_target)`:

<!-- snippet: recipe_qte#qte_mash -->
```ink
=== grapple ===
You lock arms — force the blade aside!
~ qte_mash("push", 10, 5, "thrown_down")
-> broke_free

=== broke_free ===
You shove the duelist back a full step.
-> bout_end

=== thrown_down ===
Your boots leave the ground; the sand greets you.
-> bout_end
```

`# qte_attempts:` grants retries; `# qte_fail_effect:` adds a screen effect
on failure. `qte_sequence` (button string in order) and `qte_choice` (timed
pick) round out the set.

**See also:** [QTE functions](../reference/functions/qte.md),
[QTE tags](../reference/tags/qte.md),
[result variables](../reference/variables/result-vars.md).
