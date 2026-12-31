/*
CHARACTERS:
  guide:
    description: A gallery guide who demonstrates how characters speak with emphasis — shouting, whispering, and calling out key terms.
    default: sarah_baker_base
    tags: guide, demo
*/

/*
STYLES:
  ghost:
    color: 88ccff
    italic: true
    float: true
  banner:
    size: xl
    bold: true
*/

// ============================================
// STORY METADATA (read by the story selector)
// ============================================
VAR _title = "Text Styles Demo"
VAR _agentic_ink_schema = "2.0"
VAR _description = "Inline text-styling markup — yell, whisper, key terms, and a custom style — shown in authored prose and in LLM-generated dialogue."
VAR _author = "AgenticStory Team"
VAR _version = "1.0"
VAR _tags = "demo, styling, markup, reference"
VAR _estimated_minutes = "2"
VAR _compatible_characters = "sarah_baker_base, aria_vale_base"
VAR _content_warnings = ""

// Doubles as the Ink-safety fixture: the STYLES block is stripped by the
// preprocessor and the inline markup survives compilation as literal text for
// the display layer. Compiled by storyCompile.test.ts; walked by
// textStylesStory.test.ts.

-> authored_demo

// 1) Authored prose — every built-in voice + a custom style, written by hand.
=== authored_demo ===
The sentry spins around. !!HALT — who goes there!!
"((I mean no harm))," you whisper, hands raised.
He nods toward the case: take the [[Sunblade]] and go.
@ghost@Something watches from the rafters.@@
Wow!! That was close. (No styling on this one.)
...

-> generated_demo

// 2) LLM-generated dialogue — the beat asks the guide to USE the markup, which
// the model knows from the delivery-markup instruction in its system prompt.
=== generated_demo ===
# speaker: guide
# max_exchanges: 0
# beat: A guard kicks the door in. Shout a warning at the visitor to get down, then drop to a frightened whisper begging them to stay quiet — and tell them the one thing that can save them now is the Sunblade.
...
-> END
