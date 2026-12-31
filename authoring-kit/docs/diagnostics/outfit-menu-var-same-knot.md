<!-- keywords: outfit-menu-var-same-knot, checker diagnostic, lint rule -->

# `outfit-menu-var-same-knot`

The menu's \<slot>_request_* VARs are read in the same knot that opens the menu — they still hold the previous pick.

Everything in the `# outfit_menu:` knot is evaluated on the same Continue, BEFORE the handler writes the pick. Put the tag on a contentless logic knot (`tags + -> confirm_knot`) and read `$<slot>_request_label$` / `$<slot>_request_desc$` in the destination knot.
