// 1.14 conformance fixture (names and pronouns in story text) — every future
// release keeps this story AND src/lib/conformance/slotWords.test.ts green
// UNMODIFIED. Extend coverage by adding new fixtures, never by editing this
// one.
//
// Locks: {slot.<key>} prints the cast character's word for the key's role,
// whatever pronoun the author pictured; her/his are the possessive (him/them
// is the object); Capitalized and UPPERCASE keys; first_name/last_name with
// the display-name fallback; {player.<key>} reads _player_pronouns at the
// moment the line runs; $slot.key$ in a prose tag.

/*
CHARACTERS:
  vendor:
    description: A street vendor for pronoun testing.
    pronouns: she/her
    first_name: Mara
    last_name: Quill
  guard:
    name: Officer Dale
    description: A night guard for pronoun testing.
    pronouns: he/him
  keeper:
    description: A lighthouse keeper for pronoun testing.
    pronouns: xe/xem/xyr/xyrs/xemself
*/

VAR _title = "Conformance: Names and Pronouns"
VAR _agentic_ink_schema = "1.14"
VAR _player_pronouns = ""

-> market

=== market ===
# media: $vendor.she$ stands behind the cart
{vendor.first_name} {vendor.last_name} counts {vendor.her} cash. {vendor.She} handed {vendor.him} the change.
Pictured as a man: {guard.He} counted {guard.his} cash and kept it for {guard.himself}.
Pictured as she, cast as xe: {keeper.She} trimmed {keeper.her} lamp; the oil is {keeper.hers}; {keeper.she} did it {keeper.herself}.
No first name given: {guard.first_name} and {keeper.last_name}.
Shouting: "{vendor.HER} CART!"
-> registration

=== registration ===
Before registration: {player.they} and {player.them}.
~ _player_pronouns = "she/her"
After registration: {player.she}, {player.her}, {player.herself}.
* [Thank {vendor.them}]
    Thanked {vendor.them}.
    -> END
