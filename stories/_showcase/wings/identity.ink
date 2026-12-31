// THE INK GALLERY — wings/identity.ink
// One wing of the showcase. The main file (_showcase.ink) INCLUDEs this file;
// its knots can be reached from every other file, and it can reach theirs.

// ============================================================================
// SECTION 7b: IDENTITY PARLOR - Names and Masks
// Features: the player-identity system — _player_name (a story-cast cover
//           identity via dialogue_text), the Settings character sheet, and
//           the superhero unmasking (clearing the cast so the sheet shows).
//
// HOW THE IDENTITY SYSTEM WORKS (the 👤 line in every dialogue prompt):
//
// The player has a permanent CHARACTER SHEET in Settings — name, pronouns,
// persona. By DEFAULT every character knows it: a story that declares
// nothing greets the player by their sheet name. A player who wants to be
// nobody just leaves the sheet empty. Sheet edits apply on the very next
// generated line — no restart.
//
// What a character CALLS the player resolves fresh on every line:
//
//   1. BELIEF — the name the player TOLD this character in-world. It is
//      remembered per character (a `player.known_as` fact in their memory
//      file), so a lie told to one character never informs another, and it
//      outranks everything until the player corrects it.
//   2. STORY CAST — a non-empty `_player_name` VAR. The script's casting:
//      hardcode it ("You are Bobby the rent collector"), or collect it from
//      the player like this parlor does. `_player_pronouns` and
//      `_player_persona` cast the same way, per field.
//   3. THE SHEET — unless `_player_unknown` (comma slot-list or "all")
//      denies this character. `_player_known` re-grants over a denial, so
//        VAR _player_unknown = "all"
//        VAR _player_known = "stalker"
//      is the thriller shape: nobody knows you except the one who has been
//      watching. All plain VARs — flip them mid-story for an unmasking.
//   4. ANONYMOUS — "name unknown to you; never invent one." Characters who
//      grow familiar with a nameless player start ASKING for a name.
//
// Names are CONTENT, never memory keys: whatever a character calls the
// player, stored memories always say "the player" — so recasting, lying,
// or editing the sheet never corrupts what anyone remembers.
//
// Full reference: authoring-kit/docs/reference/concepts/player-identity.md.
// ============================================================================

=== identity_parlor ===
// scene: "Identity Parlor - cloaks, masks, and the names beneath them"
# room: guide
-> ip_cover_desk

= ip_cover_desk
// A STATIC intro — no # beat: here, by design. The parlor opens with plain
// prose and a direct input, so the first LLM line you see is the guide
// already using the cover name (the payoff, not the setup).
You step into a small parlor lined with mirrors and hanging cloaks.
A brass plaque reads: "Who you are is a setting. Who you SAY you are is a story."
...

// dialogue_text() collects the cover identity — an alias, not your real
// name. Assigning it to the reserved `_player_name` VAR force-casts it:
// from the NEXT generated line, every character in this story addresses
// you by it, no matter what your Settings sheet says.
~ temp alias = dialogue_text("Take a cover identity - any FALSE name you like:")
{ alias == "":
    ~ alias = "The Gray Ghost"
    // Empty-input fallback (house rule): never leave a blank identity.
}
~ _player_name = alias
-> ip_cover_greeting

= ip_cover_greeting
// The guide's identity line now carries the cover name — the beat just
// tells them to lean on it. $_player_name$ expands in tags like any VAR.
# speaker: guide
# max_exchanges: 0
# beat: The visitor has just put on a cover identity. Greet them by the name on your identity line — $_player_name$ — as if it has always been their name. Perfectly deadpan: as far as you are concerned, that IS who they are. One or two sentences.
...

Behind the scenes: your REAL identity lives in Settings, on the You tab under "Your Stable Identity" — name, pronouns, and a one-line persona. Set it now if you like; it applies on the very next line, no restart. Right now the cover name is overriding it. Leave it empty and, outside this parlor, you are simply nobody — characters will eventually ask.
...

+ [Pull back the hood - reveal your true identity]
    -> ip_reveal
+ [Keep the mask on and slip out]
    // The cover comes off at the door either way — a parlor prop must not
    // recast you for every other exhibit in the gallery.
    ~ _player_name = ""
    The cloak slides from your shoulders on the way out. The parlor keeps its secrets.
    ...
    -> hub
+ [Read the mirror placards - names and pronouns]
    ~ _player_name = ""
    -> ip_names_pronouns

= ip_reveal
// THE UNMASKING. Stash the alias FIRST (the beat still needs to speak the
// old name), then clear the cast — with `_player_name` empty and nothing
// declaring `_player_unknown`, the very next line resolves to your Settings
// sheet: the reveal is instantly apparent to everyone present.
~ showcase_alias = _player_name
~ _player_name = ""
# speaker: guide
# max_exchanges: 0
# beat: The superhero moment. The person you knew as $showcase_alias$ has just pulled back their hood, and their true identity is now on your identity line. Act genuinely astonished — say the old name ($showcase_alias$), then their real name with real weight, the way a city says it when the mask finally comes off. If your identity line still shows no name, be even more shaken: beneath the mask there was no one at all. Two or three sentences.
...

That is the whole system: the sheet is who you are, `_player_name` is who the story casts you as, and what you TELL a character is what that one character believes. Memory never stores any of these names — just "the player" — so no mask can follow you home.
...

+ [Back to the hub] -> hub
+ [Read the mirror placards - names and pronouns] -> ip_names_pronouns

= ip_names_pronouns
// NAMES AND PRONOUNS IN STORY TEXT (Agentic Ink 1.14).
// Any character can be cast into any slot, so narration never hardcodes a
// name or a "she". Write the pronoun YOU picture after the slot's name, and
// the reader sees the cast character's word in the same role:
//   {detective.she} {detective.he} {detective.they}   → subject (she/he/they/xe…)
//   {detective.him} {detective.them}                  → object  ("you saw her")
//   {detective.her} {detective.his} {detective.their} → possessive ("her coat")
//   {detective.hers} {detective.theirs}               → standalone ("it's hers")
//   {detective.herself} {detective.himself}           → reflexive
// "her" and "his" always mean the possessive. For "you saw her" write
// {x.him} / {x.them}; for "it's his" write {x.hers} / {x.theirs}.
// Capitalize the key at a sentence start ({x.She}); UPPERCASE shouts ({x.HER}).
// {x.first_name} / {x.last_name} come from the character file and fall back to
// the full name {x}. {player.<pronoun>} reads _player_pronouns, then the
// Settings sheet — at the moment the line runs.
//
// Keys swap PRONOUNS, never verbs: "{x.She} is" would read "They is" for a
// they/them character (the checker warns). Before a present-tense verb use the
// name; after a pronoun key use past tense or a modal ("{x.She} can", "'ll").
// Characters set this up in their TOML (first_name, last_name, pronouns).
// Full reference: authoring-kit/docs/reference/concepts/names-and-pronouns.md
# media_from: detective
# media: looking into a tall mirror, adjusting a coat collar
The first mirror is labelled with a calling card: {detective}. Underneath, in smaller type: "{detective.first_name}, if we're friends. {detective.last_name}, if we're not."
{detective.She} can't help a glance at {detective.herself} in the glass. The coat is {detective.hers}; the vanity is all {detective.her} own, and {detective.she} would be the first to admit it.
...
// The same idea written as if the trainer were a man — it reads right for
// whoever was cast in the trainer slot on the cast screen. Note the last
// key: a standalone "his" ("the spare one is his") is {trainer.theirs}, because
// {trainer.his} always means "his bottle" (her/their bottle for other casts).
The second mirror shows {trainer.first_name} mid-stretch. You toss {trainer.him} a towel; {trainer.he}'ll want {trainer.his} water bottle next, and the spare one is {trainer.theirs} too.
...
// The player: set here for one line, then restored. A story would normally
// collect pronouns with dialogue_text() or # input_var:, exactly like the
// cover name above.
~ temp sheet_pronouns = _player_pronouns
~ _player_pronouns = "xe/xem/xyr/xyrs/xemself"
The last mirror shows you, cast as xe/xem for this placard: {player.They} could stare at {player.themself} all day, and the reflection would still be {player.theirs}.
~ _player_pronouns = sheet_pronouns
...

+ [Back to the hub] -> hub
