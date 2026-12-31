<!-- keywords: how scenes work, knots and beats, structure a conversation scene, scene basics -->

# Scenes, beats, and conversations

**Scene = knot (`===`), beats = stitches (`=`).** Scene-level tags on the
knot (`# room:`, `# media:`) apply to every stitch. One structural rule: a
knot whose body is only tags before its first stitch needs an explicit
`-> first_stitch` divert, or it crashes on entry.

## How a beat plays

`# beat:` directs ONE generated moment. With `# max_exchanges: 0` the
character speaks once and stops; with a higher count (unset = 3) the scene
becomes a real conversation — the player types, the character answers,
until the count runs out or [`# after_exchanges:`](../tags/after_exchanges.md)
cuts away. The player always sees how many replies are left under the
input; add [`# exchanges_aware: true`](../tags/exchanges_aware.md) when the
character should know too.

## A conversation that listens for goals

A conversation does not have to be all-or-nothing. With
[`# on_reply: decide`](../tags/on_reply.md) the beat lists goals as
`# option:` lines, and every line the player sends is checked against them
before the character answers. A goal that is met plays a stitch you wrote
(a picture, a stat change, a reveal) and, when that stitch diverts back,
the conversation carries on with the same text box and reply count. Lines
that meet no goal get an ordinary reply. Full shape:
[Run an open conversation that listens for goals](../../recipes/conversation-goals.md).

## The `...` pause: a click to move on

A line holding only `...` means "the player clicks to move on". It never
cancels a conversation — the beat above it decides when the click comes:

- **After a speak-once beat**: the line plays, then a tap. Put one before a
  divert, or the line flashes past into the next scene.
- **After a conversation beat**: the player talks first, and a
  **Continue** control beside Send lets them move on any time. When the
  replies run out the input closes and the pause waits for the tap, so the
  last reply can be read. Scoring and goals work as usual.
- **With buttons, don't add one.** A `...` between a conversation beat and
  its choices hides the buttons until the conversation ends — the buttons
  are the way forward.

Every `...` tap clears the text box, so the next moment shows alone. A
conversation that should simply end when its replies run out needs no
`...` at all: it moves on by itself.

## Beats and prose in one segment

They play in document order, one tap per piece: prose above the tags shows
first; prose below waits until the beat (or whole conversation) finishes.
Quoted prose (`"Any questions?"`) renders under the speaker's nameplate;
unquoted prose is nameless narration. Each mixed piece costs the player a
tap — looping scenes (hubs, menus) should be static prose with no beat.

## What the player sees

The text box **clears on knot change** and **appends within a knot** —
same-knot stitch moves stack dialogue in one scrollable scene; a new knot
is a fresh screen. Structure scenes accordingly: knot boundaries are your
scene cuts.

## More than one character

List everyone present in [`# room:`](../tags/room.md) (they all witness —
see [memory](memory-system.md)). The player gets a "To:" selector in open
conversations; lock scripted moments with `# addressing: locked`. Direct
individual characters with the per-slot
[`# beat_<slot>:` family](../tags/families.md), and give secret-keepers a
standing brief via the `_direction_<slot>` VAR (only that character ever
sees it).
