// Part of conformance_include_test (frozen). A knot with a stitch, using a VAR
// from the main file, a VAR from another included file and a function from a
// third.

=== second_room ===
The second room is in parts/second_room.ink. {main_flag: The main file's flag is visible here.}
~ score = bump(score)
~ rooms_seen += second
-> inner

= inner
A stitch inside an included knot. The first room's note: {first_room_note}.
-> ending
