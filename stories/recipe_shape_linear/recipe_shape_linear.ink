// Recipe fixture: "Sketch a linear story's structure before writing dialogue."
// Source of authoring-kit/docs/recipes/shape-linear.md.
// Teaches: the structure pass — one knot per scene, STUB: placeholder prose
// that names the scene and says what happens there, [Go to: knot] choices,
// and NO # beat: yet. A linear story is a spine of scenes; branches split off
// and rejoin it. Finished example of this shape: stories/_sarah_street_corner/.

/*
CHARACTERS:
  vendor:
    description: A street vendor who runs a cart on the corner.
*/

VAR _title = "Recipe: Linear Story Structure"
VAR _agentic_ink_schema = "2.0"

-> arrive

// snippet: spine
=== arrive ===
STUB: arrive — the player walks up to the cart and the vendor sizes them up.
+ [Go to: haggle] -> haggle
+ [Go to: pay_full_price] -> pay_full_price

=== haggle ===
STUB: haggle — the player talks the price down; the vendor pushes back.
-> hand_over

=== pay_full_price ===
STUB: pay_full_price — the player pays without arguing; the vendor warms up.
-> hand_over

=== hand_over ===
STUB: hand_over — the vendor hands over the goods. Both branches meet here.
+ [Go to: leave] -> leave

=== leave ===
STUB: leave — the player walks off. The story ends.
-> END
// end-snippet
