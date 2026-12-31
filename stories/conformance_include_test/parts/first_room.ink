// Part of conformance_include_test (frozen). Above its first knot an included
// file may hold declarations.

VAR first_room_note = "seen"

=== first_room ===
The first room is in parts/first_room.ink.
~ score = score + 1
~ rooms_seen += first
+ [Go on] -> second_room
