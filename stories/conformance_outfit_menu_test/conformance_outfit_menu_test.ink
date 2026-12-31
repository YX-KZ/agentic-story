// Conformance fixture (outfit menu, Agentic Ink 1.6) — additive to the frozen
// suites. Locks the # outfit_menu: / # outfit_menu_for: tag surface (title
// $var$ expansion, per-beat clearing) and the <slot>_request_desc result VAR
// joining the four 1.3 <slot>_request_* VARs.
//
// NOTE: the walk is ENGINE-level (no StoryPlayer, no overlay), so it exercises
// tag PARSING, $var$ expansion, and VAR injection — NOT the SelectionList UI
// or the pick/commit flow (covered by the outfitController unit tests and the
// mounted outfitMenuPattern test). With no handler running, the walk simply
// follows the logic knot's divert — the same fall-through a pick produces.

/*
CHARACTERS:
  dresser:
    description: A wardrobe attendant with outfits to offer.
    default: sarah
*/

VAR _title = "Conformance: Outfit Menu"
VAR _agentic_ink_schema = "1.6"
VAR occasion = "the gala"

-> wardrobe

=== wardrobe ===
The attendant rolls out the wardrobe rack.
-> open_menu

// Contentless logic knot: the menu tags flush at knot exit; the
// StoryPlayer handler would park here until the player picks, then fall
// through this divert. Result VARs are read in the DESTINATION knot only.
=== open_menu ===
# outfit_menu: Pick a look for $occasion$
# outfit_menu_for: dresser
-> confirm_pick

=== confirm_pick ===
The attendant holds the chosen outfit up to the light.
-> ending

=== ending ===
Fitting over.
-> END
