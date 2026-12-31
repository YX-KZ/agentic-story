<!-- keywords: index, search, find a tag, what tag does -->

# Index — Agentic Ink 2.0

Match your task against the phrases below and open ONLY the matched files. Tasks first — they cover whole workflows. For a single symbol lookup (one tag/function/variable), grep [index-symbols.md](index-symbols.md) for a keyword, or construct the path directly: tag `# foo:` → `reference/tags/foo.md`, function `bar()` → `reference/functions/bar.md`.

## Tasks (recipes)

- Ask the player their name, store it, and have characters remember it — *ask for a name, store the name, characters remember the player, name capture, introduce yourself, remember me next time* → [recipes/capture-player-name.md](recipes/capture-player-name.md)
- Make some characters not know who the player is — *stranger, character doesn't know me, hidden identity, unmasking, meet as strangers* → [recipes/hide-player-identity.md](recipes/hide-player-identity.md)
- Mark a big moment so characters bring it up in later sessions — *remember this victory, bring up past events, memorable scene, callback to earlier, returning player greeting* → [recipes/memorable-moment.md](recipes/memorable-moment.md)
- Play a flashback or tutorial that characters must not remember — *flashback, dream sequence, tutorial not remembered, cutscene memory off* → [recipes/flashback-without-memory.md](recipes/flashback-without-memory.md)
- Build a first conversation scene with a character — *first scene, basic conversation, start a dialogue, hello world story, character talks to player* → [recipes/first-conversation-scene.md](recipes/first-conversation-scene.md)
- Let the player chat freely, then show choices — *talk then choose, choices after conversation, free chat before options* → [recipes/chat-then-choices.md](recipes/chat-then-choices.md)
- Branch the story based on what the player types — *branch on typed text, understand what the player wants, intent routing, classify the answer* → [recipes/route-typed-input.md](recipes/route-typed-input.md)
- Run an open conversation that listens for goals — *open conversation with goals, listen for what the player says, react when the player compliments, director controls a free conversation, intent triggers a scene, multiple goals in one conversation, reveal information when asked, answer questions about items, lore on demand, keep facts out of the prompt* → [recipes/conversation-goals.md](recipes/conversation-goals.md)
- Write a monologue that hits your points, with pacing and interruptions — *monologue, villain speech, interrogation, character talks at length, say this exact line, dramatic pause between lines, let the player interrupt, buttons during a monologue, walk away mid-speech, skip the speech* → [recipes/planned-monologue.md](recipes/planned-monologue.md)
- Build a hub menu the player can return to — *hub, menu scene, return to the main room, explore locations, repeatable choices* → [recipes/revisitable-hub.md](recipes/revisitable-hub.md)
- Track relationship and custom stats that persist between sessions — *relationship points, friendship stat, custom stat, persistent counter, stats survive restart* → [recipes/custom-stats.md](recipes/custom-stats.md)
- Score how well the player persuades a character — *persuasion check, judge the conversation, roleplay grading, convince the guard* → [recipes/llm-scored-persuasion.md](recipes/llm-scored-persuasion.md)
- Add a countdown the player must beat — *time limit, countdown pressure, answer before time runs out, bomb timer* → [recipes/timed-challenge.md](recipes/timed-challenge.md)
- Add press-the-button quick-time events — *quick time event, reaction challenge, press button fast, action sequence* → [recipes/quick-time-events.md](recipes/quick-time-events.md)
- Show the right image for each moment of the scene — *show matching image, picture per scene, image search, photo slideshow* → [recipes/right-image-for-the-moment.md](recipes/right-image-for-the-moment.md)
- Give a character outfits and switch between them — *change clothes, outfit switch, costume change, appearance stages* → [recipes/outfits-and-transitions.md](recipes/outfits-and-transitions.md)
- Sketch a new linear story's structure before writing dialogue — *new story, outline the scenes, structure first, skeleton, stub, linear story, plan the flow* → [recipes/shape-linear.md](recipes/shape-linear.md)
- Sketch a new game with rounds before writing dialogue — *new story, structure first, skeleton, stub, round based game, win or lose, best of three* → [recipes/shape-rounds.md](recipes/shape-rounds.md)
- Sketch a new open-ended chat before writing dialogue — *new story, structure first, skeleton, stub, open ended chat, interrogate a character, debrief, ask how I did* → [recipes/shape-open-chat.md](recipes/shape-open-chat.md)

## Concepts

- `Story slots vs. library characters` — *difference between slot and character, cast a character into a role, swap characters between stories, who plays the role* → [reference/concepts/slots-vs-characters.md](reference/concepts/slots-vs-characters.md)
- `Creating a character file` — *create a character, make a new character file, character toml format, character personality and voice, add my own character* → [reference/characters/character-files.md](reference/characters/character-files.md)
- `Defining outfits in the character file` — *define character outfits, outfit image folders, disguise stages, outfit series in toml, transition footage* → [reference/characters/outfits.md](reference/characters/outfits.md)
- `How an image gets picked — and how to keep it fast` — *image selection is slow, cycle images without searching, slideshow from a folder, search once per scene, how images are chosen, media search tester, why did it pick this image* → [reference/concepts/media-selection.md](reference/concepts/media-selection.md)
- `Relationship stats — how characters change over time` — *standing and willing, character changes over time, betrayal consequences, earn a character's trust, character reacts differently, how many times met* → [reference/concepts/relationship-stats.md](reference/concepts/relationship-stats.md)
- `The memory system` — *how memory works, characters remember across sessions, witness isolation, what characters know, which lines are remembered, quoted line remembered, monologue remembered* → [reference/concepts/memory-system.md](reference/concepts/memory-system.md)
- `Player identity` — *does the character know my name, player identity resolution, anonymous player, character sheet* → [reference/concepts/player-identity.md](reference/concepts/player-identity.md)
- `Names and pronouns in story text` — *character pronouns in story text, he or she in narration, first name, last name, non-binary character, they them, neopronouns, recast a character, player pronouns in text* → [reference/concepts/names-and-pronouns.md](reference/concepts/names-and-pronouns.md)
- `What persists between sessions` — *what survives between sessions, save data, persistent variables, story stat counters* → [reference/concepts/persistence.md](reference/concepts/persistence.md)
- `Tag lifecycle` — *sticky vs per-beat tags, when tags clear, tag lasts how long* → [reference/lifecycle.md](reference/lifecycle.md)
- `Tag value grammar` — *tag value syntax, variable expansion in tags, duration format, dollar sign variables* → [reference/grammar.md](reference/grammar.md)
- `Scenes, beats, and conversations` — *how scenes work, knots and beats, structure a conversation scene, scene basics* → [reference/concepts/dialogue-scenes.md](reference/concepts/dialogue-scenes.md)
- `Splitting a story into several files (INCLUDE)` — *INCLUDE, split a story into several files, chapters in separate files, more than one ink file, include another file, shared functions file, long story* → [reference/concepts/multi-file-stories.md](reference/concepts/multi-file-stories.md)
- `HUD buttons: how an action knot ends` — *stuck in a loop, hud button does nothing, leave a loop from a button, -> DONE, how an action knot ends, button moves the story, -> DONE vs -> END* → [reference/concepts/hud-buttons.md](reference/concepts/hud-buttons.md)
- `The showcase sample, file by file` — *example of a feature, working example, sample story, showcase, which file shows, see a timer example, see a QTE example, see a media example, see a monologue example* → [samples/showcase.md](samples/showcase.md)
