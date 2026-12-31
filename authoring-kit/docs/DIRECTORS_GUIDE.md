<!-- keywords: tutorial, make your first character, make your first story, direct the AI, natural dialogue, share a story -->

# Director's Guide: your first character and story

## You are the director, not the scriptwriter

The character file says who someone is. The story says what happens to them.
The AI writes the words, so **any character can play any part**.

- **Give the situation and the aim, not the line.**
- **Direct the turns that matter.** If the plot needs the shopkeeper to lose
  their temper, say so. How that anger sounds is still the character's.
- **Use stats to decide when things change.** A score makes it clear when a
  reaction triggers, so the AI doesn't have to guess: each insult takes points
  away, and below a set level the character turns cold or angry.
- **Leave everyday manner to the character.** Don't write their name,
  pronouns or habits into the story.
- **"If this, then that" works.** One direction can cover several turns: "If
  they stall, hurry them. If they apologize, soften a little. If they mock
  you, go cold."
- **Quote sparingly.** A quoted line tends to come out the same whoever is cast.
- **Expect anything.** The player can type whatever they like.

### See the difference

A detective is questioning you. The part can be cast as a good cop or a bad cop.

Instead of this:

```
# beat: Say "Tell me where you were last night."
```

which gets you something like:

> **Good cop:** Tell me where you were last night.
> **Bad cop:** Tell me where you were last night.

write this:

```
# beat: Find out where they were last night.
```

which gets you something like:

> **Good cop:** Long night, huh? Have some coffee. Walk me through it, from dinner on.
> **Bad cop:** Don't waste my time. Last night. Where?

When words must be exact (a password, a promise), put them in quotes on their
own story line, under `# speaker:`. Without quotes, a line is narration.

## Your character: copy one

In your user folder (**Settings → Data → Content → Open User Folder**), copy
`characters/sarah_baker_base` and name the copy like `mara_quinn_harbor`. In
the copy, delete `memories` if it is there, then open `character.toml` and make
it yours. [What each field does](reference/characters/character-files.md).

### Pictures

Delete Sarah's pictures and their `.txt` files, and add your own. **You don't
have to write the descriptions:** with an image analysis model installed, the
app writes a `.txt` beside each new picture.

Those files matter. The app picks a picture by its description, so if the wrong
one keeps showing up, open its `.txt` and fix it: say the expression, pose and
framing. **Authoring Tools → Media Search Tester** shows what a phrase will pick.

## Your story

A story is a text file. Make `stories/closing_time/closing_time.ink` (the two
names must match) and open it in any plain text editor:

```ink
/*
CHARACTERS:
  shopkeeper:
    description: Runs a small late-night shop.
    default: sarah_baker_base
*/

VAR _title = "Closing Time"
VAR _agentic_ink_schema = "2.0"

-> arrive

=== arrive ===
Rain drives you into the only shop still lit.
...
-> counter

=== counter ===
-> talk

= talk
# speaker: shopkeeper
# max_exchanges: 5
# after_exchanges: 5 -> goodbye
# show_choices: always
# on_reply: decide
# option: history, asks how long the shop has been here or how it started -> history
# option: kind, says something nice about the shop -> flattered
# beat: A stranger came in from the rain near closing. Make small talk. Answer what they actually say, in a line or two.

+ [Head back out] -> goodbye

= history
# speaker: shopkeeper
# max_exchanges: 0
# beat: They asked about the shop. Tell them one thing about it you don't usually share.
-> talk

= flattered
{ flattered > 1: -> talk }
# stat: shopkeeper, standing, +5
# speaker: shopkeeper
# max_exchanges: 0
# beat: They paid the shop a compliment. Take it your own way.
-> talk

=== goodbye ===
# speaker: shopkeeper
# max_exchanges: 0
# beat: They are leaving. Send them off, with a nod to something they told you.
...
-> END
```

`shopkeeper` is a [**slot**](reference/blocks/characters.md): a part in the
story, not a person. `default:` picks who plays it, and the player can swap in
anyone.

### The code, by name

The story language is [Ink](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md), with added `#` tags for directing the AI.

| Code | Name | What it does |
|---|---|---|
| `=== counter ===` | [Knot](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md#3-knots) | A scene. Entering a new knot clears the screen. |
| `= talk` | [Stitch](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md#6-includes-and-stitches) | A part of a knot. |
| `-> history` | [Divert](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md#4-diverts) | Goes to that knot or stitch at once. |
| `-> END` | [End](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md#4-diverts) | Ends the story. |
| `+ [Head back out]` | [Sticky choice](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md#sticky-choices) | A button that is there every time. |
| `* [Head back out]` | [Choice](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md#2-choices) | A button that disappears once picked. |
| `{ flattered > 1: -> talk }` | [Condition](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md#3-conditional-blocks-ifelse) | From the second visit on, goes straight back to the `talk` stitch. |
| `# speaker:` | [Speaker tag](reference/tags/speaker.md) | Which slot is talking. |
| `# beat:` | [Beat](reference/tags/beat.md) | Your direction for the character. |
| `# max_exchanges:` | [Reply limit](reference/tags/max_exchanges.md) | How many times the player can reply. `0`: the character speaks once. |
| `# after_exchanges:` | [Reply cut-off](reference/tags/after_exchanges.md) | Where to go when the replies are used up. |
| `# show_choices:` | [Choice timing](reference/tags/show_choices.md) | When the buttons appear. |
| `# on_reply: decide` | [Reply check](reference/tags/on_reply.md) | Checks each reply against your options. |
| `# option:` | [Option](reference/tags/decide.md) | Something to listen for, and where to go. |
| `# stat:` | [Stat](reference/tags/stat.md) | Changes a score the character keeps. |
| `...` | [Pause](reference/concepts/dialogue-scenes.md) | Waits for the player to tap. |

**`+` or `*`?** This one trips up everybody. Use `+` for anything the player
can come back to, such as a menu or a way out. A `*` button is gone after one
use, so a knot the player returns to can run out of buttons.

### The knots and stitches in this story

| Name | Kind | What happens |
|---|---|---|
| `arrive` | Knot | Narration sets the scene, then waits for a tap. |
| `talk` | Stitch | The open conversation. The other stitches hang off this one. |
| `history` | Stitch | Plays if the player asks about the shop. The character shares something, and the talk goes on. |
| `flattered` | Stitch | Plays if the player compliments the shop. The character likes them better, and the talk goes on. |
| `goodbye` | Knot | The send-off, after five replies or the button. Then the story ends. |

### Standing

`standing` is how a character feels about the player, from −100 to 100.
`# stat: shopkeeper, standing, +5` raises it by five. It is saved with the
character and follows them into every story: be rude today and they are colder
next week. The `[standing]` table in `character.toml` says how *this* character
acts at each level, so you don't have to.
[More on relationships](reference/concepts/relationship-stats.md).

## The open conversation

The `= talk` stitch is where the story comes alive. The player types freely, and you listen
for the things you care about.

- `# max_exchanges: 5` allows five replies. `# after_exchanges:` says where to
  go then.
- `# on_reply: decide` has the AI check each reply against your `# option:`
  lines before the character answers.
- Describe what the player **does** ("says something nice about the shop"), not
  a topic ("the shop").
- A matched option plays its stitch, and `-> talk` diverts back to the
  `talk` stitch, in the same conversation. The player never sees the seam.
- A reply that matches nothing gets an ordinary answer from `# beat:`.
- `{ flattered > 1: -> talk }` makes the reward happen only once.
- Always leave a button out.

[Conversation goals in depth](recipes/conversation-goals.md) shows how to reveal
facts only when asked.

## Play it, then bend it

Restart the app and play. Say something kind, then something odd. Cast a
different shopkeeper and play again: if both sound alike, your directions are
saying too much.

**Ctrl+D** (**Cmd+D** on a Mac) shows what the AI was told. To check for
mistakes, run this from your user folder (`check.sh` on Mac and Linux):

```
.\authoring-kit\check.cmd stories\closing_time\closing_time.ink --strict
```

For a longer example, copy `stories/_sarah_street_corner` under a new name,
rename its `.ink` file to match, and change a direction or add an `# option:`
with its own stitch. Look at its `small_talk` knot and the `chat` stitch inside it.

## Show one exact picture

To put a particular object or place on screen (a letter, a key, the back room),
put the picture in the **story** folder, since it belongs to the story and not
to whoever is cast. Save it as `stories/closing_time/media/old_photo.jpg`, then
name it in the stitch that needs it, here the `history` stitch:

```
= history
# media: media/old_photo.jpg
# speaker: shopkeeper
```

A file name shows that file. Anything else after `# media:` is a description, and
the app searches for the closest picture.

## Share it

Playing writes your own history **into the story and character folders**, in a
folder called `memories`. Here is what to delete (✗) and what to send (✓):

```
AgenticStory/                        your user folder: never zip all of it
├── stories/
│   └── closing_time/                ✓ send this folder
│       ├── closing_time.ink         ✓ your story
│       ├── media/
│       │   ├── old_photo.jpg        ✓ your picture
│       │   └── old_photo.txt        ✓ its description
│       ├── image_vectors.bin        ✓ saves others a wait
│       └── memories/                ✗ what was said, and your progress
├── characters/
│   └── mara_quinn_harbor/           ✓ send this folder
│       ├── character.toml           ✓ who they are
│       ├── portrait.png             ✓ a picture
│       ├── portrait.txt             ✓ its description
│       ├── image_vectors.bin        ✓
│       └── memories/                ✗ what they remember about you
└── userdata/                        ✗ your saves and settings
```

The rule is the same everywhere: **delete every `memories` folder.** If your
story has its own `characters` folder inside it, each character there has a
`memories` folder too. It is separate from the story's: delete both.

A `memories` folder belongs to the app. Don't put your own pictures or sound in
one: the app won't show them.

1. **Copy** the two ✓ folders somewhere else.
2. In the **copies**, delete everything marked ✗. Deleting the originals erases
   your own history.
3. Zip the copies and send them.

Whoever gets the zip puts each folder into their own `stories` or
`characters` folder.
