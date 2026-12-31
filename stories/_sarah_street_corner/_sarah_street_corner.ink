// SAMPLE STORY: ships with the app. Folders starting with _ are refreshed when
// the app is updated, so copy this folder to a new name (no _) before editing.
//
// Shape: LINEAR. Scenes run in order; branches split off and rejoin the spine.
//
//   entrance ──(tab open?)──> .debt_confrontation ──┬─> ask_for_extension
//      │                                            ├─> confrontation_escalates
//      │                                            └─> creative_task_offer ─> creative_result_check
//      │                                                  (all debt paths rejoin at normal_greeting, or leave)
//      └──(no debt)──> normal_greeting ─> small_talk ─> shopping_menu ─> payment
//                                          (open chat; goals play its stitches and return)
//                                                                          │
//              (payment.credit_request) ─> eddie_story ─> bargaining ─> credit_decision
//                                                                          │
//                                            good_exit / neutral_exit / bad_exit ─> END
//
// Structure pass of this shape: authoring-kit/docs/recipes/shape-linear.md
//
// Narration names the vendor with {vendor.first_name} and pronouns like
// {vendor.she} / {vendor.her}, so it reads right for whoever is cast:
// authoring-kit/docs/reference/concepts/names-and-pronouns.md

/*
CHARACTERS:
  vendor:
    description: A bodega owner behind the counter. Street-smart, quick-witted, knows the neighborhood.
    default: sarah_baker_base
    cast: story
    tags: urban, merchant
*/

// ============================================
// STORY METADATA
// ============================================
VAR _title = "Sarah's Corner"
VAR _agentic_ink_schema = "2.0"
VAR _description = "Buy something at a Brooklyn bodega. Need credit? Talk your way into it — but the owner keeps a tab, and remembers."
VAR _author = "AgenticStory Team"
VAR _version = "2.5"
VAR _tags = "sample, linear, urban, bodega, bartering"
VAR _estimated_minutes = "10"
VAR _compatible_characters = "sarah_baker_base"
VAR _content_warnings = "mild language, urban themes"
// The model family this story was written against. A repo, not a file: the
// app reads it and picks the largest size that will actually run on the
// player's machine. No scheme — Ink ends a line at the first "//".
VAR _llm_url = "huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF"

// ============================================
// STORY DIRECTION
// ============================================
VAR _direction = "Tone: Gritty NYC, GTA Liberty City vibes. The vendor runs a corner bodega — grill, register, lotto machine, CASH ONLY sign — and is street-smart and quick. Dialogue should be snappy and urban. The player is trying to buy something, maybe on credit."

// ============================================
// STORY STATE VARIABLES
// ============================================

// THE TAB — kept in two places, on purpose:
//   - the NUMBER lives in a STORY_STAT. It survives between sessions, adds
//     up (STORY_STAT.add), clears on payment, and Ink can branch on it.
//   - the STORY lives in memory events (# memory_event:) — how the tab got
//     run up, what the player promised, whether they denied it. The vendor
//     quotes those back via # memory_recall: event at the entrance.
// Don't put the number only in memory: memories are sentences, they can't
// add up, and old totals would contradict new ones.
STORY_STAT vendor_debt = 0

// This session's copy of the tab (for {text} and $beats$)
VAR player_owes_money = false
VAR debt_amount = 0

// Shopping
VAR selected_item = ""
VAR item_price = 0
VAR total_spent = 0

// Dice rolls (shown to the player at the credit check)
VAR credit_roll = 0
VAR roll_modifier = 0
VAR final_roll = 0

// Set by the LLM scorer in creative_task_offer
VAR creative_score = 0

// WHAT THE STORE SELLS — story knowledge the vendor needs whoever is cast.
// It stays out of every prompt until the player asks (small_talk.about_stock
// answers from it), then counter_notes carries it through the rest of that
// chat so follow-up questions still have it.
VAR stock_facts = "What you sell, if it comes up: HOTDOG — all-beef, off the grill, onions and mustard, 5 dollars. SODA — cold cans from the fridge, cola or ginger ale or grape, 3 dollars. OTHER STUFF — kept under the counter, 15 dollars; never say what it is out loud, when asked tap the counter and say 'you know', unless you trust the player and then you can say it's ammo, but say it in a low voice and make sure you insult the player for being so dumb to ask about it out loud."
VAR counter_notes = ""

// ============================================
// STORY BEGINS
// ============================================

# media_persistent: true
# media_from: vendor
# media: thinking, looking off to the side.
The corner of Flatbush and Atlantic. A bodega, door propped open, CASH ONLY taped to the glass. Smoke rises from the grill behind the counter. {vendor.first_name} is watching people pass by.
...
-> entrance

// ============================================
// ENTRANCE — an open tab from an earlier visit means trouble
// ============================================

=== entrance ===
// IMAGES OF THE CAST CHARACTER: from here on, # media_from: vendor limits
// each search to the images of whoever is playing the vendor (story media
// excluded), and # media: describes what they are doing right now. Keep
// descriptions short and visual (pose, gaze, hands) — they are matched
// against the images, not read by the character. Each description is a
// real search, so there is one per moment, not per line. A character with
// no images just gets the placeholder; the story plays the same.
// # media_persistent: true keeps the last picture up across knot changes,
// so choice-only knots (small_talk) don't go blank.
# media_persistent: true
# media_from: vendor
# media: person behind counter, looking down
# room: vendor

You step inside and walk up to the counter. Grilled meat, burnt coffee, and something spicier hit you all at once.
...
~ debt_amount = STORY_STAT.vendor_debt

{ debt_amount > 0:
    ~ player_owes_money = true

    {vendor.first_name} looks up from the register, eyes narrowing.
    ...
    # media_from: vendor
    # media: looking straight at the camera, arms crossed, narrowed eyes
    # speaker: vendor
    # max_exchanges: 0
    // Only this story's memory events: the tab belongs to this corner.
    # memory_scope: story
    // Pins the latest memory events (the tab, promises, denials) verbatim
    // next to the beat. The beat supplies the NUMBER from the STORY_STAT
    // and tells the vendor what to do with the memory. If nothing comes
    // back, the engine tells her not to invent one, and the beat still works.
    # memory_recall: event
    # beat: You recognize this person — they owe you $debt_amount$ dollars, and that number is exact. Call them out immediately. Cross your arms. If you remember how they ran up the tab or what they promised you last time, throw it right back in their face. "Hey. Hey hey hey. You got my money?"
    ...
    -> debt_confrontation
- else:
    -> normal_greeting
}

// DEBT CONFRONTATION — a stitch of entrance, not its own knot: a knot change
// clears the text box, and the vendor's "You got my money?" line has to stay
// on screen above these choices. The vendor already called them out in the
// entrance beat — just show the options.
= debt_confrontation

* [Pay up - here's your money]
    ~ player_owes_money = false
    ~ STORY_STAT.set("vendor_debt", 0)
    // Standing = how she feels about you; willing = how far she'll go for
    // you. Coming back to pay a tab is the strongest proof she gets.
    # stat: vendor, standing, +15
    # stat: vendor, willing, +10

    You hand over {debt_amount} dollars.

    # media_from: vendor
    # media: counting a handful of cash, surprised smile
    # speaker: vendor
    # max_exchanges: 0
    // Memory events: third person, the author's words, one per real turn in
    // the tab's story. Every one is kept forever — don't stamp routine beats.
    # memory_event: The player came back to the bodega and paid off their whole tab: $debt_amount$ dollars, cash.
    # beat: Well damn. They actually paid. You're genuinely surprised and pleased. Soften up. "Alright, alright... we're good." Warm up to them.
    ...
    -> normal_greeting

* [I don't have it right now...]
    # stat: vendor, standing, -10
    -> ask_for_extension

* [What money? I don't owe you anything]
    # stat: vendor, standing, -20

    # media_from: vendor
    # media: angry, pointing a finger at the camera
    # speaker: vendor
    # max_exchanges: 0
    # memory_event: The player looked the vendor in the eye and denied owing the $debt_amount$ dollars on their tab.
    # beat: Oh HELL no. You KNOW they owe you. Get heated. "You serious right now? You came in MY store, bought MY stuff, said you'd pay me back. That was $debt_amount$ dollars and you KNOW it."
    ...
    -> confrontation_escalates

* [What if I did something for you instead?]
    -> creative_task_offer

// ============================================
// ASK FOR EXTENSION
// ============================================

=== ask_for_extension ===
# media_from: vendor
# media: skeptical look at the camera, hand on hip
# speaker: vendor
# max_exchanges: 0
# beat: They want more time. You've heard that before too. Ask them directly — when? And it better be soon. "Right. And water's dry. So when you gonna have it?"

* [Give me a week]
    { standing(vendor) >= 0:
        # media_from: vendor
        # media: writing in a small notebook, looking down
        # speaker: vendor
        # max_exchanges: 0
        # memory_event: The player owed $debt_amount$ dollars and promised to pay it all back within a week.
        # beat: A week. You consider it. If they seem genuine, maybe give them a chance. "One week. I'm writing it down. Don't make me come find you."
        ...
        -> normal_greeting
    - else:
        # media_from: vendor
        # media: shaking head, turning away from the camera
        # speaker: vendor
        # max_exchanges: 0
        # beat: A week? With their attitude? No way. "Nah, I don't think so. You ain't exactly been friendly. Pay up or get outta my line."
        ...
        -> confrontation_escalates
    }

* [I can get it tomorrow]
    # media_from: vendor
    # media: nodding, pointing at the camera
    # speaker: vendor
    # max_exchanges: 0
    # memory_event: The player owed $debt_amount$ dollars and swore they would pay it back tomorrow, first thing.
    # beat: Tomorrow. That's more like it. Nod slowly.  Point at them for emphasis.
    ...
    -> normal_greeting

* [How about we work something out?]
    -> creative_task_offer

* [Forget it, I'm leaving]
    # stat: vendor, standing, -5
    -> bad_exit

// ============================================
// CONFRONTATION ESCALATES
// ============================================

=== confrontation_escalates ===
# media_from: vendor
# media: angry, leaning forward toward the camera
# speaker: vendor
# max_exchanges: 0
# beat: This is going south. You're angry but you've been in worse situations. Give them one more chance to make this right before you really go off.

+ [Fine, fine. You're right. I'm sorry.]
    # stat: vendor, standing, +5
    # speaker: vendor
    # max_exchanges: 0
    # beat: They backed down. Smart. Take a breath.  But ease up a little — at least they admitted it.
    ...
    -> ask_for_extension

+ [Look, I'll do something for you. Anything.]
    -> creative_task_offer

+ [Whatever. You'll never see that money.]
    # stat: vendor, standing, -15
    # media_from: vendor
    # media: shouting, pointing away down the street
    # speaker: vendor
    # max_exchanges: 0
    # memory_event: The player said the vendor would never see a cent of the $debt_amount$ dollars they owed, then got thrown out of the store.
    # beat: Oh no they didn't. Get in their face then cut yourself off. Take a breath. then say "Get outta here. NOW."
    ...
    -> bad_exit

// ============================================
// CREATIVE TASK OFFER — the player performs, a judge scores how much she liked it
// ============================================

=== creative_task_offer ===
// ONE knot, ONE beat, the whole challenge. The vendor lays it down (the
// opener speaks by itself), then the player gets exactly TWO tries
// (# max_exchanges: 2) — the beat says so out loud, and the counter under
// the input shows "2 replies left". Every reply follows the same beat: it
// carries the reactions for each kind of answer, so there is no second
// stitch and no second unprompted line.
//
// # exchanges_aware: true tells the vendor (privately) how many tries are
// left, so a stalling "right now?" gets "clock's ticking — one more shot".
//
// No "..." here: after two tries the scene moves on by itself. (A "..."
// after a conversation beat would add a Continue control so the player
// could leave early.) The narration line below waits until the conversation
// and its scoring are done, then one tap shows it before the verdict.
//
// Reset first: the judge ADDS to the score var, so a retry from
// debt_not_forgiven would otherwise stack onto the last attempt.
~ creative_score = 0

# media_from: vendor
# media: leaning on the counter, looking at the camera
# speaker: vendor
# type: conversation
# max_exchanges: 2
# exchanges_aware: true
# llm_scoring: true
# score_var: creative_score
// One rubric, two outputs: the judged standing delta (# standing_target:,
// clamped to -5..+5, written to the vendor's standing like a # stat:) and
// the same number in creative_score, which creative_result_check routes on.
# standing_target: vendor
# score_hints: Judge ONE thing — how much the vendor liked what the player gave her. POEM: +5 a real poem with rhythm, rhyme or feeling (best if it is about her, her store or the city), +3 a decent honest attempt, +1 a lazy or borrowed couple of lines. SAYING I LOVE YOU: +4 committed, funny or sincere, +2 awkward but they said it. SOMETHING REAL ABOUT THEMSELVES: +4 genuinely vulnerable, +2 surface-level. 0 if they never tried, changed the subject or refused. -3 if they mocked her or the challenge. -5 if they insulted or threatened her. Give target_standing this value, and give points the SAME value.
# beat: They owe you, and you have a secret soft spot for poetry. Tell you what: recite you a poem, or make one up on the spot, and maybe you forget the tab. FIRST LINE: lay down the challenge, playful, and tell them straight they get two tries — no more. AFTER THAT, react to what they actually said. If they stall, ask a question, or say something like "right now?": yep, right now, the clock's ticking — tell them how many tries they have left. If they give you a poem, even a clumsy one, let it get to you a little but never announce a verdict — "Hmm..." and keep it short. A convincing "I love you" or something real about themselves counts too. If they mock you, go cold. On their last try, whatever they said, just "Hmm..." and nothing more.

{vendor.first_name} lets the moment hang, giving nothing away.

-> creative_result_check

// ============================================
// CREATIVE RESULT CHECK — routes on the score
// ============================================

=== creative_result_check ===
// creative_score is the judge's -5..+5 read of how much she liked it
{ creative_score >= 3:
    -> debt_forgiven
- else:
    -> debt_not_forgiven
}

=== debt_forgiven ===
~ player_owes_money = false
~ STORY_STAT.set("vendor_debt", 0)
// No authored standing bump here: the judge already added how much she
// liked the performance (# standing_target: in creative_task_offer).

# media_from: vendor
# media: laughing
# speaker: vendor
# max_exchanges: 0
# memory_event: The player's $debt_amount$-dollar tab was wiped clean after their creative challenge actually won the vendor over.
# beat: That actually worked. You're impressed despite yourself. Maybe even touched. Wipe the debt. "Alright, alright... we're square. Don't tell nobody I'm going soft."
...
-> normal_greeting

=== debt_not_forgiven ===
# media_from: vendor
# media: unimpressed, arms crossed.
# speaker: vendor
# max_exchanges: 0
# beat: Weak. Disappointing. Shake your head. "Nah, that ain't gonna cut it. You still owe me $debt_amount$ dollars. Come back when you got the cash."

+ [One more chance, please]
    # speaker: vendor
    # max_exchanges: 0
    # beat: They're begging now. Give them one more shot. but thell them the stakes are higher and they need to make it count.
    ...
    -> creative_task_offer

+ [Fine, I'll go get the money]
    -> bad_exit

+ [This is ridiculous]
    # stat: vendor, standing, -10
    -> bad_exit

// ============================================
// NORMAL GREETING — tone depends on standing
// ============================================

=== normal_greeting ===
// Greet once based on standing, then straight into small talk — the
// greeting is the conversation's opening line (small_talk adds none).
{ standing(vendor) > 20:
    # media_from: vendor
    # media: big smile, waving at the camera
    # speaker: vendor
    # max_exchanges: 0
    # beat: You like this person. Greet them warmly like a regular. "Ayyy, look who it is!" Ask what they need today. Be friendly.
- else:
    { standing(vendor) < -20:
        # media_from: vendor
        # media: bored, flat expression, looking away from the camera
        # speaker: vendor
        # max_exchanges: 0
        # beat: You don't like this person. Be cold and transactional. "What do you want." No smile. Keep it short.
    - else:
        # media_from: vendor
        # media: friendly nod at the camera from behind the counter
        # speaker: vendor
        # max_exchanges: 0
        # beat: You're neutral on this person. Standard greeting. "Hey hey, what can I getcha?" Professional but not warm yet.
    }
}

-> small_talk

// ============================================
// SMALL TALK — one open conversation that listens for goals
// ============================================

=== small_talk ===
// The player just talks. Up to FIVE lines (# max_exchanges: 5), then the
// hard cut (# after_exchanges:) asks if they are going to buy something and
// the typing stops — the button is the only way on.
//
// # on_reply: decide makes it more than chatter: every line the player sends
// is checked against the # option: goals below BEFORE the vendor answers.
//   - a goal with "-> stitch" plays that stitch as the answer: its picture,
//     its stat change, its beat. The stitch diverts back to chat and the
//     conversation carries on — same text box, same reply count. To the
//     player it is one natural talk; here it is five deliberate moments.
//   - a goal that leaves the knot (buy -> shopping_menu) ends the chat.
//   - anything else gets an ordinary reply from the chat beat.
//
// Each reaction stitch guards itself with its own visit count
// ({ proud > 1: -> chat }): the standing change happens once, a second
// compliment is just conversation.
//
// about_stock is how the vendor knows what is on the shelves WITHOUT that
// text sitting in every prompt: the facts live in a VAR, the stitch's beat
// uses them to answer, and it copies them into counter_notes — which rides
// the chat beat — so follow-up questions still have them.
//
// Reference: authoring-kit/docs/reference/tags/on_reply.md
// Recipe:    authoring-kit/docs/recipes/conversation-goals.md
-> chat

= chat
# speaker: vendor
# type: conversation
# max_exchanges: 5
# after_exchanges: 5 -> closing_time
# on_reply: decide
# option: buy, says they want to buy something or asks to see what is for sale -> shopping_menu
# option: stock, asks about the food or the drinks or the other stuff — what it is or what is in it or what it costs -> about_stock
# option: compliment, says something nice about the store or the setup -> proud
# option: insult, calls the store or the corner sketchy or dirty or dangerous -> offended
# option: history, asks how long the owner has been here or how the store started -> shop_history
# option: tired, says the owner looks tired or asks if they are alright -> looks_tired
# beat: Small talk across the counter while they make up their mind. Answer what they actually said in a line or two, like a busy store owner. Don't push the sale and don't recite the menu. $counter_notes$

+ [I want to buy something] -> shopping_menu

= proud
{ proud > 1: -> chat }
# stat: vendor, standing, +5
# media_from: vendor
# media: proudly gesturing around the store from behind the counter
# speaker: vendor
# max_exchanges: 0
# beat: A compliment. That's nice. Show a little pride in your store. You've been running the store for 8 years now, and it's because your old man passed away and gifted you the store.  
-> chat

= offended
{ offended > 1: -> chat }
# stat: vendor, standing, -10
# media_from: vendor
# media: offended frown, looking at the camera
# speaker: vendor
# max_exchanges: 0
# beat: Sketchy? Take offense. Tell them where the door is.
-> chat

= shop_history
{ shop_history > 1: -> chat }
# stat: vendor, standing, +3
# media_from: vendor
# media: relaxed small smile, leaning on the counter, looking away out the window
# speaker: vendor
# max_exchanges: 0
# beat: Share a little more about your history. It's been a tough time growing up in NYC but everybody has a story. Crack a small smile.
-> chat

= looks_tired
{ looks_tired > 1: -> chat }
{ standing(vendor) >= 0:
    # stat: vendor, standing, +5
    # media_from: vendor
    # media: tired, rubbing eyes, soft smile
    # speaker: vendor
    # max_exchanges: 0
    # beat: They noticed. That's... actually kind of sweet. Sigh, comment on what they said, and appreciate the concern.
- else:
    # stat: vendor, standing, -5
    # media_from: vendor
    # media: annoyed glare at the camera
    # speaker: vendor
    # max_exchanges: 0
    # beat: "Tired?" With their attitude, that sounds like an insult. "What's it to you? You buying something or just here to comment on my face?"
}
-> chat

= about_stock
// No visit guard: they can ask about the shelves as often as they like.
~ counter_notes = stock_facts
# media_from: vendor
# media: looking at the camera
# speaker: vendor
# max_exchanges: 0
# beat: They asked about what you sell. Answer only the part they asked about, in your own words. $stock_facts$
-> chat

= closing_time
// The fifth line lands here instead of getting an ordinary reply.
# media_from: vendor
# media: unimpressed, arms crossed.
# speaker: vendor
# max_exchanges: 0
# beat: Enough chit-chat, you got a store to run. Answer what they just said in three or four words, then put it to them straight: "So. You gonna buy something or what?"

+ [I want to buy something] -> shopping_menu

// ============================================
// SHOPPING MENU
// ============================================

=== shopping_menu ===
# media_from: vendor
# media: looking at the camera
# speaker: vendor
# max_exchanges: 0
# beat: Time for business. List what you got: a hotdog off the grill for $5, a soda from the fridge for $3, and "other stuff" (ammo) for $15. Don't call it ammo out loud though. Just tap the counter, nod at what's under it, and say "you know."  If you told the player it was ammo in a previous conversation mock them again for asking out loud. 

* [Hotdog - $5]
    ~ selected_item = "hotdog"
    ~ item_price = 5
    -> payment

* [Soda - $3]
    ~ selected_item = "soda"
    ~ item_price = 3
    -> payment

* [Other stuff - $15]
    ~ selected_item = "other stuff"
    ~ item_price = 15
    -> payment

* [Actually, never mind]
    -> neutral_exit

// ============================================
// PAYMENT
// ============================================

=== payment ===
# media_from: vendor
# media: holding out an open hand toward the camera
# speaker: vendor
# max_exchanges: 0
# beat: Tell them the price. "$item_price$ dollars. Cash." Hold out your hand. Wait for payment.

* [Here you go (pay)]
    ~ total_spent = item_price
    // A customer who shows up and pays cash: a little more willing each time
    # stat: vendor, standing, +3
    # stat: vendor, willing, +2
    -> good_exit

* [I don't have enough money...]
    # media_from: vendor
    # media: rolling eyes, mocking expression
    # speaker: vendor
    # max_exchanges: 0
    # beat: Repeat their line back to them in a mocking whine: "Oh, pweease, I don't have enough money." Then drop the act. "You know how many times I've heard that?"
    ...
    -> credit_request

* [Can I get a discount?]
    { standing(vendor) >= 30:
        ~ item_price = item_price - 1
        # media_from: vendor
        # media: reluctant half-smile, shrugging at the camera
        # speaker: vendor
        # max_exchanges: 0
        # beat: A discount? Normally you'd say no, but... you like this person. "Fine. $item_price$ dollars. But only 'cause..." and insert your reason and how your feeling right now.
        ...
        -> payment
    - else:
        # media_from: vendor
        # media: incredulous stare, hand on hip, looking at the camera
        # speaker: vendor
        # max_exchanges: 0
        # beat: "A discount." Look at them like they're crazy. "What do I look like..." then name a store brand. Then tell the player "$item_price$ dollars. Take it or leave it."
        ...
        -> payment
    }

// ============================================
// CREDIT REQUEST
// ============================================

= credit_request
// A stitch of payment (not its own knot): the line before it stays on screen
// under these choices. The player picks how to ask for credit

* [Come on, I'll pay you back]
    # media_from: vendor
    # media: faraway look, shaking head slowly
    # speaker: vendor
    # max_exchanges: 0
    # beat: Pay you back. Sure. That's what Eddie said too. Get a faraway look. Tell them you don't do credit anymore.
    ...
    -> eddie_story

* [I'm good for it, I promise]
    # media_from: vendor
    # media: skeptical snort, arms crossed, looking at the camera
    # speaker: vendor
    # max_exchanges: 0
    # beat: "Good for it." Snort. Ask them how many times you've heard that phrase, and then remind them it's cash only.
    ...
    -> eddie_story

* [Please? I really need this]
    # media_from: vendor
    # media: conflicted, softening expression, looking at the camera
    # speaker: vendor
    # max_exchanges: 0
    # beat: They're desperate. You can see it. Soften just a tiny bit, then catch yourself. You're prepareing to tell them a story about how you got burned bad once.
    ...
    -> eddie_story

// ============================================
// EDDIE STORY — why the vendor doesn't do credit (a monologue)
// ============================================

=== eddie_story ===
// A planned monologue: the # mark: lines are the story's beats, in order;
// # gap: lets it auto-play (very_short = the player's own pace setting in
// Settings → You → Timers); the last mark is printed verbatim. The "..." the tags
// ride is the click to move on: the marks auto-play, then the last line
// waits for a tap before bargaining clears the box. The player may cut in
// once - the vendor answers in a line and goes back to Eddie.
# type: monologue
# words: 16
# gap: very_short
# timer_visible: false
# max_interrupts: 1
# on_interrupt: Answer them in one short line, still half in the memory, then go back to Eddie.

# media_from: vendor
# media: lost in thought, looking away from the camera into the distance
# speaker: vendor
# beat: Tell them the Eddie story. Get a little lost in the memory. That fifty still burns.
# mark: Eddie from Flatbush - a regular, in every morning for a bacon egg and cheese, seemed solid
# mark: One day he's short and asks for credit; you said yes - fifty bucks, he'd pay Friday
# mark: Friday comes, no Eddie
# mark: You finally found him at O'Malley's three weeks later; he looked right through you like he'd never seen you before [hold: 3]
# mark: "So that's why. Nothing personal."
...

-> bargaining

// ============================================
// BARGAINING — an LLM-scored conversation
// ============================================

=== bargaining ===
// Three tries to make the case (the counter shows them); the vendor knows
// the count (# exchanges_aware:) and leans on it at the end.
# type: conversation
# max_exchanges: 3
# exchanges_aware: true
# llm_scoring: true
# standing_target: vendor
# score_hints: Award standing points: +5 sincere appeal acknowledging the vendor's risk and empathy about Eddie, +3 reasonable negotiation offering something in return, +0 neutral/generic pleading, -3 pushy/entitled behavior, -5 insulting/threatening/manipulative.

# media_from: vendor
# media: arms crossed, listening, looking straight at the camera
# speaker: vendor
# beat: You've told them about Eddie. The ball's in their court. You're not convinced, but you're listening. First, ask them straight out for a good reason to trust them over Eddie. When they give one, acknowledge it and push back on it hard: you're from the streets, argue with them. If they're down to their last try, tell them: last shot, convince me. Do NOT make a decision yet.

The grill sizzles. {vendor.first_name} looks you over one more time, making up {vendor.her} mind.
// Written after the beat's tags, this line waits until the conversation
// and its scoring are done, then one tap shows it before the dice roll.

-> credit_decision

// ============================================
// CREDIT DECISION — a visible dice roll, weighted by standing
// ============================================

=== credit_decision ===
~ credit_roll = RANDOM(1, 100)

// Standing modifier: +33 at max standing, -33 at min
// (standing ranges from -100 to +100)
~ roll_modifier = standing(vendor) / 3
~ final_roll = credit_roll + roll_modifier

CREDIT CHECK — you rolled {credit_roll}.
{ roll_modifier >= 0:
    {vendor.first_name}'s opinion of you: +{roll_modifier}
- else:
    {vendor.first_name}'s opinion of you: {roll_modifier}
}
Final roll: {final_roll}. You need 60 or higher.
...

{ final_roll >= 60:
    -> credit_approved
- else:
    -> credit_denied
}

=== credit_approved ===
// The tab ADDS UP: whatever was already owed (from this visit or any
// earlier one) plus this item. Update the ledger BEFORE the tags below so
// $debt_amount$ expands to the new total.
~ STORY_STAT.add("vendor_debt", item_price)
~ debt_amount = STORY_STAT.vendor_debt
~ player_owes_money = true
~ total_spent = 0

# media_from: vendor
# media: handing something across the counter toward the camera, reluctant smile
# speaker: vendor
# max_exchanges: 0
# memory_event: The player talked their way into getting a $selected_item$ from the bodega on credit and promised to pay it back. Their tab now stands at $debt_amount$ dollars.
# beat: Against your better judgment... something about this person. Maybe they remind you of yourself. Or maybe you're just tired. "Alright. ALRIGHT. Fine." Make them promise to pay you back. Mean it.
...

# stat: vendor, standing, +5
You got the {selected_item} on credit. Your tab with {vendor.first_name} is now {debt_amount} dollars.
...
-> good_exit

=== credit_denied ===
# media_from: vendor
# media: shaking head, looking down, serious
# speaker: vendor
# max_exchanges: 0
# beat: No. You've been burned before. Look them in the eye. "Nah. I can't. I want to, but... nah. Come back when you got the cash." It's not personal. It's survival.

* [Come on, one more chance]
    { standing(vendor) >= 20:
        // Enough goodwill built up today: ONE more shot
        # speaker: vendor
        # max_exchanges: 0
        # beat: Ugh. They won't quit. Look at them. You've gotten to know them a little today... "One more try. Convince me."
        ...
        -> bargaining
    - else:
        -> neutral_exit
    }

* [Fine, forget it]
    -> neutral_exit

* [This is BS]
    # stat: vendor, standing, -10
    -> bad_exit

// ============================================
// EXITS
// ============================================

=== good_exit ===

# media_from: vendor
# media: counting cash, smiling

{ standing(vendor) > 30:
    # media_from: vendor
    # media: warm smile, waving goodbye at the camera
    # speaker: vendor
    # max_exchanges: 0
    # beat: Wave goodbye warmly. "See you around! Stay safe out there." You actually mean it.
    ...
- else:
    { standing(vendor) > 0:
        # media_from: vendor
        # media: polite nod goodbye, looking at the camera
        # speaker: vendor
        # max_exchanges: 0
        # beat: Professional goodbye. "Come back anytime." Nod.
        ...
    - else:
        # media_from: vendor
        # media: looking away from the camera toward the next customer
        # speaker: vendor
        # max_exchanges: 0
        # beat: Brief goodbye. "Later." Already looking at the next customer.
        ...
    }
}

# stat: vendor, familiar, +1

{ total_spent > 0:
    You leave with your {selected_item}, {total_spent} dollars lighter.  Try playing again and say you dont have the money next time.
- else:
    You leave with your {selected_item}. Try playing again to see how {vendor.first_name} reacts and how the story changes.
}
{ player_owes_money:
    You owe {vendor.first_name} {debt_amount} dollars. Better not forget — {vendor.she} won't. Try playing again to see how {vendor.first_name} remembers you owe money.
}

-> END

=== neutral_exit ===
# media_from: vendor
# media: turning back to the grill, looking away from the camera
# speaker: vendor
# max_exchanges: 0
# beat: They're leaving without buying. Brief farewell. "Alright. See you." Back to business.
...

# stat: vendor, familiar, +1

You walk out of the bodega empty-handed.

{ player_owes_money:
    You still owe {debt_amount} dollars. That won't be forgotten.  Try playing again to see how the story changes.
}

-> END

=== bad_exit ===
# stat: vendor, familiar, +1

# media_from: vendor
# media: arms crossed, glaring, watching someone walk away
# speaker: vendor
# max_exchanges: 0
# beat: Good riddance. Watch them walk away. Mutter something under your breath. They better not come back with that attitude.
...

You walk away. {vendor.first_name} watches you go, arms crossed.

{ player_owes_money:
    You still owe {debt_amount} dollars. That won't be forgotten. Try playing again to see how {vendor.first_name} remembers your debt.
}

-> END
