// Part of conformance_include_test (frozen). Functions in a file at the story
// root: an included file does not have to sit in a subfolder.

=== function bump(value) ===
~ return value + 1

=== function passed(value) ===
~ return value >= PASS_MARK
