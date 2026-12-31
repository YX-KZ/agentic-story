// SAMPLE STORY: ships with the app. Folders starting with _ are refreshed when
// the app is updated, so copy this folder to a new name (no _) before editing.
//
// Shape: OPEN CHAT. One conversation the player can steer, topic knots that
// come back to it, and an exit that is always on screen.
//
//   opening ─┬─> how_did_i_do ──┐
//            ├─> their_opinion ─┤──> chat (same three buttons) ──> ...
//            └─> farewell ──> END
//
// Pick any character from your library. They remember the stories you've
// played with them (memory is per character, across stories), so you can
// ask how you did.
//
// Their picture follows the conversation: each chat knot pairs a # media:
// description (the framing) with # media_per_line: true, so every line the
// guest speaks re-picks the image that matches their reaction — no LLM call,
// the image captions do the work (authoring-kit/docs/reference/tags/media_per_line.md).
//
// Structure pass of this shape: authoring-kit/docs/recipes/shape-open-chat.md

/*
CHARACTERS:
  guest:
    description: Any character from your library. Pick one you've played a story with.
    default: sarah_baker_base
    cast: player
*/

VAR _title = "Debrief"
VAR _agentic_ink_schema = "2.0"
VAR _description = "Sit down with any character and ask how you did. They remember the stories you've played together."
VAR _author = "AgenticStory Team"
VAR _version = "1.0"
VAR _tags = "sample, open chat, memory, debrief"
VAR _estimated_minutes = "5"
VAR _direction = "Tone: relaxed and candid, like two people talking after the day is done. The character speaks as themselves, remembering adventures they shared with the player. Keep replies to 2-3 sentences."

// This chat is ABOUT past stories, so it must not become one. "off" skips
// the automatic session outcome and END summary for this story; without it,
// every debrief would add its own summary and crowd the real adventures
// out of "# memory_recall: outcome" next time.
VAR _memory_outcome = "off"

// Filled from the character's stats right before the opinion beat.
// Stats never reach prompts on their own: the author passes them in.
VAR opinion = 0

// The guest can be ANY library character, so narration never assumes a name
// or pronoun: {guest.first_name} and {guest.she} / {guest.her} print the
// cast character's own (authoring-kit/docs/reference/concepts/names-and-pronouns.md).
{guest.first_name} pulls up a chair across from you and sets {guest.her} drink down.
...
-> opening

// ============================================
// OPENING: greet, and bring up the last adventure if there is one
// ============================================

=== opening ===
# speaker: guest
# media: waist-up shot of the character looking at the camera
# media_per_line: true
# memory_recall: outcome
# max_exchanges: infinite
# show_choices: always
# beat: The player has sat down to talk. Greet them. If you remember a recent adventure with them, mention it in one line; if you remember none, say so honestly and ask what they'd like to talk about. Never invent a shared past. Then follow wherever the player takes the conversation.

+ [How did I do?] -> how_did_i_do
+ [What do you really think of me?] -> their_opinion
+ [I'm done for now] -> farewell

// ============================================
// CHAT: where the topics come back to
// ============================================

=== chat ===
# speaker: guest
# media: waist-up shot of the character looking at the camera
# media_per_line: true
# max_exchanges: infinite
# show_choices: always
# beat: Ask what else is on the player's mind, then follow wherever they take the conversation.

+ [How did I do?] -> how_did_i_do
+ [What do you really think of me?] -> their_opinion
+ [I'm done for now] -> farewell

// ============================================
// TOPICS
// ============================================

=== how_did_i_do ===
# speaker: guest
# media: waist-up shot of the character looking at the camera
# media_per_line: true
# memory_recall: outcome
# max_exchanges: infinite
# show_choices: always
# beat: The player asked how they did. Think back to the most recent adventure you remember with them and review it frankly: one thing they did well, one thing they fumbled, and one specific moment you remember. If you remember no adventure with them, say so and ask them to tell you about it. Never invent one. Then take follow-up questions.

+ [Ask something else] -> chat
+ [I'm done for now] -> farewell

=== their_opinion ===
~ opinion = standing(guest)
-> their_opinion_answer

=== their_opinion_answer ===
# speaker: guest
# media: waist-up shot of the character looking at the camera
# media_per_line: true
# max_exchanges: infinite
# show_choices: always
# beat: The player asked what you really think of them. Your standing with them is $opinion$ on a scale from -100 (you can't stand them) to 100 (you'd trust them with anything). Answer honestly in your own voice, and back it up with something they actually did, if you remember anything. Then take follow-up questions.

+ [Ask something else] -> chat
+ [I'm done for now] -> farewell

// ============================================
// FAREWELL
// ============================================

=== farewell ===
# speaker: guest
# max_exchanges: 0
# beat: The player is heading out. Say goodbye in a line or two. If you talked about an adventure, send them off with one piece of advice for next time.
...
{guest.first_name} raises {guest.her} glass as you go.
-> END
