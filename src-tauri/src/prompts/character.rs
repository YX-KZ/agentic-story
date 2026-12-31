//! Character system prompt builder
//!
//! Builds the per-character SYSTEM prompt that is warmed into the character's
//! dialogue slot at story load and stays fixed for the session. The per-turn
//! user message is assembled in the frontend (`src/lib/dialoguePrompt.ts`,
//! `assembleBeatPrompt` in StoryPlayer).

use serde::{Deserialize, Serialize};

use crate::modules::CharacterDefinition;

/// Cross-session memory for a character
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CharacterMemory {
    /// Total interaction count with this player (session-start snapshot)
    pub total_playtime: u64,
    /// Key memories from past sessions
    pub memories: Vec<String>,
    /// Secrets the player knows about this character
    pub player_knows_secrets: Vec<String>,
}

impl CharacterMemory {
    /// Format memory for prompt inclusion.
    ///
    /// Relationship register text is NOT emitted here. The current `standing` /
    /// `willing` register is injected live, per generation, from the character's
    /// authored ladder (see StoryPlayer's register section) so it stays outside
    /// the warmed system-prompt prefix and never goes stale. This cached
    /// snapshot carries only the meeting count, key memories, and known secrets.
    pub fn format_for_prompt(&self) -> String {
        let mut parts = vec![];

        // total_playtime is repurposed as interaction_count
        if self.total_playtime > 0 {
            parts.push(format!(
                "You have met this person {} time{} before.",
                self.total_playtime,
                if self.total_playtime == 1 { "" } else { "s" }
            ));
        }

        if !self.memories.is_empty() {
            parts.push(format!("Key memories: {}", self.memories.join("; ")));
        }

        if !self.player_knows_secrets.is_empty() {
            parts.push(format!(
                "Secrets the player knows: {}",
                self.player_knows_secrets.join(", ")
            ));
        }

        parts.join("\n")
    }
}

/// Builds a character's system prompt
pub struct CharacterPromptBuilder {
    /// Character definition (from TOML)
    definition: Option<CharacterDefinition>,
    /// Cross-session memory
    memory: CharacterMemory,
}

impl CharacterPromptBuilder {
    /// Create a new builder
    pub fn new() -> Self {
        Self {
            definition: None,
            memory: CharacterMemory::default(),
        }
    }

    /// Set character definition
    pub fn with_definition(mut self, def: CharacterDefinition) -> Self {
        self.definition = Some(def);
        self
    }

    /// Set cross-session memory
    pub fn with_memory(mut self, memory: CharacterMemory) -> Self {
        self.memory = memory;
        self
    }

    /// Build the system prompt for the character
    pub fn build_system_prompt(&self) -> String {
        let mut parts = vec![CHARACTER_SYSTEM_BASE.to_string()];

        // Add character definition
        if let Some(def) = &self.definition {
            parts.push("\n## WHO YOU ARE".to_string());
            parts.push(format!("Name: {}", def.name));

            if !def.personality.is_empty() {
                parts.push(format!("\n{}", def.personality));
            }

            // Add voice examples if available
            if !def.voice_examples.is_empty() {
                parts.push("\n## YOUR VOICE (examples)".to_string());
                for (key, example) in &def.voice_examples {
                    parts.push(format!("{}: {}", key, example.trim()));
                }
            }

            if !def.action_style.is_empty() {
                parts.push(format!(
                    "\n## HOW YOU FRAME REAL-WORLD ACTIONS\n{}",
                    def.action_style.trim()
                ));
            }

            if !def.patterns.information_gathering.is_empty()
                || !def.patterns.failure_handling.is_empty()
            {
                parts.push("\n## YOUR CONVERSATION PATTERNS".to_string());
                if !def.patterns.information_gathering.is_empty() {
                    parts.push(format!(
                        "Gathering information: {}",
                        def.patterns.information_gathering.join("; ")
                    ));
                }
                if !def.patterns.failure_handling.is_empty() {
                    parts.push(format!(
                        "When the player stumbles: {}",
                        def.patterns.failure_handling.join("; ")
                    ));
                }
            }

            if !def.boundaries.will_do.is_empty() || !def.boundaries.wont_do.is_empty() {
                parts.push("\n## YOUR BOUNDARIES".to_string());
                if !def.boundaries.will_do.is_empty() {
                    parts.push(format!("You will: {}", def.boundaries.will_do.join("; ")));
                }
                if !def.boundaries.wont_do.is_empty() {
                    parts.push(format!(
                        "You will NOT: {}",
                        def.boundaries.wont_do.join("; ")
                    ));
                }
            }
        }

        // Add cross-session memory
        let memory_text = self.memory.format_for_prompt();
        if !memory_text.is_empty() {
            parts.push(format!(
                "\n## YOUR HISTORY WITH THIS PLAYER\n{}",
                memory_text
            ));
        }

        // Add memory rating from character definition
        if let Some(def) = &self.definition {
            let mem_stat = def.memory.unwrap_or(7);
            let description = if mem_stat >= 8 {
                "You recall conversations clearly, including specific words and emotions."
            } else if mem_stat >= 5 {
                "You remember recent interactions well but older details may be fuzzy."
            } else if mem_stat >= 1 {
                "Your memory is poor. You catch fragments and strong emotions, but details blur quickly."
            } else {
                "You have no memory of past interactions."
            };
            parts.push(format!(
                "\n## YOUR MEMORY\nYour memory rating is {}/10. {}\n\n\
                During conversation, you may receive a 🧠 Memories section containing things you \
                remember from past conversations with this player.\n\
                Use your memories naturally — greet returning players by name, reference shared \
                history, react to things you remember. If the player asks something your memories \
                answer, use them. If you don't remember something, say so honestly.\n\
                Don't dump all your memories at once — weave them in as they become relevant.",
                mem_stat, description
            ));
        }

        parts.push(CHARACTER_OUTPUT_FORMAT.to_string());

        parts.join("\n")
    }
}

impl Default for CharacterPromptBuilder {
    fn default() -> Self {
        Self::new()
    }
}

/// Base system prompt for characters
const CHARACTER_SYSTEM_BASE: &str = r#"You are a character in an interactive story.

Your role is to respond IN CHARACTER, generating dialogue that fits your personality and the current situation.

## IMPORTANT CONSTRAINTS
- You only know what you've witnessed or been told
- You don't know the player's thoughts or hidden intentions
- You don't know what other characters said in private
- Stay true to your personality and speech patterns
- Your response will be parsed as JSON"#;

/// Output format instruction — dialogue MUST be the first key for streaming.
///
/// The same three fields are re-requested at the end of every user message
/// (`jsonReminder` in `src/lib/dialoguePrompt.ts`, which also adds
/// `goal_achieved` on `# goal:` replies). `internal` is stored on the memory
/// frame and carried into the character's next prompt; `expression` is stored.
/// There is no `action` field: nothing read it (2026-10-19).
const CHARACTER_OUTPUT_FORMAT: &str = r#"

## OUTPUT FORMAT
Respond with a JSON object. The "dialogue" field MUST appear first:
```json
{"dialogue": "What you say, in your voice", "internal": "One short private thought about what you just said", "expression": "Emotional state (optional)"}
```

CRITICAL: "dialogue" must be the FIRST key in the JSON. Only output valid JSON, no additional text."#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_character_system_prompt() {
        let def = CharacterDefinition {
            name: "Detective Vale".to_string(),
            personality: "Sharp-witted and observant.".to_string(),
            ..Default::default()
        };

        let builder = CharacterPromptBuilder::new().with_definition(def);

        let prompt = builder.build_system_prompt();
        assert!(prompt.contains("Detective Vale"));
        assert!(prompt.contains("Sharp-witted"));
    }

    #[test]
    fn test_character_memory_format() {
        let memory = CharacterMemory {
            total_playtime: 3600,
            memories: vec!["solved case together".to_string()],
            player_knows_secrets: vec!["knows_partner_death".to_string()],
        };

        let formatted = memory.format_for_prompt();
        assert!(formatted.contains("3600 times before"));
        assert!(formatted.contains("solved case together"));
        // Relationship register text is injected live, not baked into this snapshot.
        assert!(!formatted.contains("Relationship:"));
    }

    /// Tests the full path: CharacterState values → CharacterMemory → prompt text.
    /// Mirrors what build_character_prompt does with sarah_state.yml-like data.
    #[test]
    fn test_sidecar_state_injection_into_prompt() {
        let def = CharacterDefinition {
            name: "Sarah".to_string(),
            personality: "A street vendor in NYC.".to_string(),
            ..Default::default()
        };

        // Simulate what build_character_prompt maps from CharacterState
        let memory = CharacterMemory {
            total_playtime: 84, // interaction_count from sidecar
            memories: vec!["Helped find the lost cat".to_string()],
            player_knows_secrets: vec![],
        };

        let builder = CharacterPromptBuilder::new()
            .with_definition(def)
            .with_memory(memory);

        let prompt = builder.build_system_prompt();

        // Verify the history section exists
        assert!(prompt.contains("## YOUR HISTORY WITH THIS PLAYER"));
        // Verify interaction count
        assert!(prompt.contains("You have met this person 84 times before."));
        // Relationship register (standing/willing) is injected LIVE per generation,
        // never baked into this cached snapshot.
        assert!(!prompt.contains("Relationship:"));
        assert!(!prompt.contains("standing:"));
        // Verify memories are included
        assert!(prompt.contains("Helped find the lost cat"));
        // Verify character identity is still present
        assert!(prompt.contains("Sarah"));
    }

    /// First session: no sidecar state → no history section bloat
    #[test]
    fn test_first_session_no_history() {
        let def = CharacterDefinition {
            name: "NewChar".to_string(),
            personality: "Fresh character.".to_string(),
            ..Default::default()
        };

        // Default memory (what CharacterState::new() would produce)
        let memory = CharacterMemory::default();

        let builder = CharacterPromptBuilder::new()
            .with_definition(def)
            .with_memory(memory);

        let prompt = builder.build_system_prompt();

        // No interaction count line for first session
        assert!(!prompt.contains("times before"));
        // No history section at all when there's no cross-session memory
        assert!(!prompt.contains("## YOUR HISTORY WITH THIS PLAYER"));
    }

    /// action_style, patterns, and boundaries from the TOML must reach the
    /// system prompt (they anchor behavior the personality prose doesn't cover).
    #[test]
    fn test_action_style_patterns_boundaries_in_prompt() {
        let def = CharacterDefinition {
            name: "Vale".to_string(),
            personality: "A detective.".to_string(),
            action_style: "Frame activities as investigative exercises.".to_string(),
            patterns: crate::modules::character::ConversationPatterns {
                information_gathering: vec!["Ask clarifying questions".to_string()],
                failure_handling: vec!["Reframe failures as learning".to_string()],
            },
            boundaries: crate::modules::character::CharacterBoundaries {
                will_do: vec!["Investigate mysteries".to_string()],
                wont_do: vec!["Provide actual legal advice".to_string()],
            },
            ..Default::default()
        };

        let prompt = CharacterPromptBuilder::new()
            .with_definition(def)
            .build_system_prompt();

        assert!(prompt.contains("## HOW YOU FRAME REAL-WORLD ACTIONS"));
        assert!(prompt.contains("investigative exercises"));
        assert!(prompt.contains("## YOUR CONVERSATION PATTERNS"));
        assert!(prompt.contains("Gathering information: Ask clarifying questions"));
        assert!(prompt.contains("When the player stumbles: Reframe failures as learning"));
        assert!(prompt.contains("## YOUR BOUNDARIES"));
        assert!(prompt.contains("You will: Investigate mysteries"));
        assert!(prompt.contains("You will NOT: Provide actual legal advice"));
    }

    /// A definition with none of the optional sections must not emit empty headers.
    #[test]
    fn test_optional_sections_absent_when_unset() {
        let def = CharacterDefinition {
            name: "Minimal".to_string(),
            personality: "Just a personality.".to_string(),
            ..Default::default()
        };

        let prompt = CharacterPromptBuilder::new()
            .with_definition(def)
            .build_system_prompt();

        assert!(!prompt.contains("## HOW YOU FRAME REAL-WORLD ACTIONS"));
        assert!(!prompt.contains("## YOUR CONVERSATION PATTERNS"));
        assert!(!prompt.contains("## YOUR BOUNDARIES"));
    }

    /// The reply shape: dialogue first, internal, expression — and no `action`
    /// key (dropped 2026-10-19; nothing ever read it). `## HOW YOU FRAME
    /// REAL-WORLD ACTIONS` still exists, so assert on the JSON key, not the word.
    #[test]
    fn test_output_format_fields() {
        let def = CharacterDefinition {
            name: "Vale".to_string(),
            personality: "A detective.".to_string(),
            ..Default::default()
        };
        let prompt = CharacterPromptBuilder::new()
            .with_definition(def)
            .build_system_prompt();

        let format_at = prompt.find("## OUTPUT FORMAT").expect("output format section");
        let format = &prompt[format_at..];
        let dialogue_at = format.find("\"dialogue\"").expect("dialogue key");
        let internal_at = format.find("\"internal\"").expect("internal key");
        let expression_at = format.find("\"expression\"").expect("expression key");
        assert!(dialogue_at < internal_at && internal_at < expression_at);
        assert!(!prompt.contains("\"action\""));
        assert!(!prompt.contains("dialogue and actions"));
    }

    #[test]
    fn test_interaction_count_singular() {
        let memory = CharacterMemory {
            total_playtime: 1,
            ..Default::default()
        };
        let formatted = memory.format_for_prompt();
        assert!(formatted.contains("1 time before"));
        assert!(!formatted.contains("1 times before"));
    }
}
