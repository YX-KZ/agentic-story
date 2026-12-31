//! Format recalled memories for LLM prompt injection.
//!
//! Memory clarity determines how much detail survives. `Gone` memories
//! are excluded entirely (returns `None`).

use super::sharpness::MemoryClarity;
use crate::memory::dialogue::storage::{is_choice_input_mode, player_line_label};

/// A memory retrieved from the store, ready for formatting.
#[derive(Debug, Clone)]
pub struct RetrievedMemory {
    /// The full content of the memory.
    pub content: String,
    /// Unix epoch seconds when the memory was formed.
    pub timestamp: i64,
    /// Optional topic label for vague formatting.
    pub topic: Option<String>,
    /// Who said this — `None` for player input, `Some("sarah")` for character speech.
    pub speaker: Option<String>,
    /// How a player line was entered (`"keyboard"`, `"wheel"`, `"voice"`,
    /// `"choice"`); `None` for character speech or when unknown. A `"choice"`
    /// is a button the player clicked — it reads back as an action
    /// (`Player chose: "…"`), never as something they said.
    pub input_mode: Option<String>,
}

/// Format a memory for injection into an LLM prompt.
///
/// Returns `None` for [`Gone`](MemoryClarity::Gone) clarity (excluded from prompt).
///
/// - Sharpness `>= 1.0` uses `[EXACT RECORD]` prefix instead of clarity label.
/// - Other levels use `[crystal clear]`, `[clear memory]`, `[fuzzy memory]`, or `[vague impression]`.
pub fn format_memory_for_prompt(
    memory: &RetrievedMemory,
    clarity: MemoryClarity,
    sharpness: f32,
) -> Option<String> {
    if clarity == MemoryClarity::Gone {
        return None;
    }

    let time_label = format_time_ago(memory.timestamp);

    // Prefix content with speaker attribution so the LLM knows who said what.
    // A player line is `Player: "…"` when they said it and `Player chose: "…"`
    // when it was a button they clicked.
    let player_label = player_line_label(memory.input_mode.as_deref());
    let attributed = match &memory.speaker {
        Some(name) => format!("{name}: \"{content}\"", content = memory.content),
        None => format!("{player_label}: \"{content}\"", content = memory.content),
    };

    match clarity {
        MemoryClarity::Crystal if sharpness >= 1.0 => {
            Some(format!("[EXACT RECORD] ({time_label}): {attributed}"))
        }
        MemoryClarity::Crystal => Some(format!("[crystal clear] ({time_label}): {attributed}")),
        MemoryClarity::Clear => Some(format!("[clear memory] ({time_label}): {attributed}")),
        MemoryClarity::Fuzzy => {
            // In production the LLM would summarize, but for now pass full content
            Some(format!("[fuzzy memory] ({time_label}): {attributed}"))
        }
        MemoryClarity::Vague if memory.speaker.is_none() && is_choice_input_mode(memory.input_mode.as_deref()) => {
            // A choice is short and is the whole decision — a vague memory of
            // it keeps the label rather than "said something…" (it was not said).
            Some(format!(
                "[vague impression] ({time_label}): {attributed}"
            ))
        }
        MemoryClarity::Vague => {
            let who = match &memory.speaker {
                Some(name) => name.as_str(),
                None => "Player",
            };
            let vague_content = match &memory.topic {
                Some(topic) => format!("{who} said something about {topic}..."),
                None => {
                    let words: Vec<&str> = memory.content.split_whitespace().take(5).collect();
                    if words.is_empty() {
                        format!("{who} said something...")
                    } else {
                        format!("{who}: \"{}...\"", words.join(" "))
                    }
                }
            };
            Some(format!(
                "[vague impression] ({time_label}): {vague_content}"
            ))
        }
        MemoryClarity::Gone => None, // unreachable but exhaustive
    }
}

/// Format seconds-since-epoch as a human-readable "time ago" string.
fn format_time_ago(timestamp: i64) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    let diff_seconds = (now - timestamp).max(0);
    let diff_minutes = diff_seconds / 60;
    let diff_hours = diff_minutes / 60;
    let diff_days = diff_hours / 24;
    let diff_weeks = diff_days / 7;
    let diff_months = diff_days / 30;
    let diff_years = diff_days / 365;

    if diff_minutes < 5 {
        "moments ago".to_string()
    } else if diff_hours < 1 {
        format!("{diff_minutes} minutes ago")
    } else if diff_hours == 1 {
        "1 hour ago".to_string()
    } else if diff_hours < 24 {
        format!("{diff_hours} hours ago")
    } else if diff_days == 1 {
        "1 day ago".to_string()
    } else if diff_days < 7 {
        format!("{diff_days} days ago")
    } else if diff_weeks == 1 {
        "1 week ago".to_string()
    } else if diff_weeks < 5 {
        format!("{diff_weeks} weeks ago")
    } else if diff_months == 1 {
        "1 month ago".to_string()
    } else if diff_months < 12 {
        format!("{diff_months} months ago")
    } else if diff_years == 1 {
        "1 year ago".to_string()
    } else {
        format!("{diff_years} years ago")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn now_secs() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64
    }

    #[test]
    fn crystal_format_with_character_speaker() {
        let memory = RetrievedMemory {
            content: "The detective found a knife.".to_string(),
            timestamp: now_secs() - 30, // 30 seconds ago
            topic: None,
            speaker: Some("Detective".to_string()),
            input_mode: None,
        };
        let result = format_memory_for_prompt(&memory, MemoryClarity::Crystal, 0.9);
        let s = result.unwrap();
        assert!(s.contains("[crystal clear]"));
        assert!(s.contains("Detective: \"The detective found a knife.\""));
        assert!(s.contains("moments ago"));
    }

    #[test]
    fn crystal_format_player_when_no_speaker() {
        let memory = RetrievedMemory {
            content: "I want to investigate the office".to_string(),
            timestamp: now_secs() - 30,
            topic: None,
            speaker: None,
            input_mode: None,
        };
        let result = format_memory_for_prompt(&memory, MemoryClarity::Crystal, 0.9);
        let s = result.unwrap();
        assert!(s.contains("[crystal clear]"));
        assert!(s.contains("Player: \"I want to investigate the office\""));
    }

    #[test]
    fn exact_record_for_perfect_sharpness() {
        let memory = RetrievedMemory {
            content: "Sensor data: temperature 22.5C.".to_string(),
            timestamp: now_secs() - 86_400 * 365, // 1 year ago
            topic: None,
            speaker: Some("Computer".to_string()),
            input_mode: None,
        };
        let result = format_memory_for_prompt(&memory, MemoryClarity::Crystal, 1.0);
        let s = result.unwrap();
        assert!(s.contains("[EXACT RECORD]"));
        assert!(s.contains("Computer: \"Sensor data: temperature 22.5C.\""));
    }

    #[test]
    fn vague_uses_topic_when_available() {
        let memory = RetrievedMemory {
            content: "The detective told me about a secret meeting at the docks.".to_string(),
            timestamp: now_secs() - 86_400 * 200,
            topic: Some("a meeting at the docks".to_string()),
            speaker: Some("Detective".to_string()),
            input_mode: None,
        };
        let result = format_memory_for_prompt(&memory, MemoryClarity::Vague, 0.4);
        let s = result.unwrap();
        assert!(s.contains("[vague impression]"));
        assert!(s.contains("Detective said something about a meeting at the docks..."));
    }

    #[test]
    fn vague_uses_first_words_when_no_topic() {
        let memory = RetrievedMemory {
            content: "The cat sat on the mat near the window.".to_string(),
            timestamp: now_secs() - 86_400 * 200,
            topic: None,
            speaker: Some("Narrator".to_string()),
            input_mode: None,
        };
        let result = format_memory_for_prompt(&memory, MemoryClarity::Vague, 0.4);
        let s = result.unwrap();
        assert!(s.contains("[vague impression]"));
        assert!(s.contains("Narrator: \"The cat sat on the...\""));
    }

    #[test]
    fn vague_player_input() {
        let memory = RetrievedMemory {
            content: "I'll check the window".to_string(),
            timestamp: now_secs() - 86_400 * 200,
            topic: None,
            speaker: None,
            input_mode: None,
        };
        let result = format_memory_for_prompt(&memory, MemoryClarity::Vague, 0.4);
        let s = result.unwrap();
        assert!(s.contains("[vague impression]"));
        assert!(s.contains("Player: \"I'll check the window...\""));
    }

    /// A clicked button reads back as an action at every clarity — never as
    /// `Player: "…"` and never as "Player said something…".
    #[test]
    fn a_choice_reads_as_an_action_not_speech() {
        let memory = RetrievedMemory {
            content: "Return to hub".to_string(),
            timestamp: now_secs() - 3600,
            topic: None,
            speaker: None,
            input_mode: Some("choice".to_string()),
        };
        for clarity in [
            MemoryClarity::Crystal,
            MemoryClarity::Clear,
            MemoryClarity::Fuzzy,
            MemoryClarity::Vague,
        ] {
            let s = format_memory_for_prompt(&memory, clarity, 0.5).unwrap();
            assert!(s.contains("Player chose: \"Return to hub\""), "{clarity:?}: {s}");
            assert!(!s.contains("Player: "), "{clarity:?}: {s}");
            assert!(!s.contains("said something"), "{clarity:?}: {s}");
        }

        // A typed line is untouched.
        let typed = RetrievedMemory { input_mode: Some("keyboard".to_string()), ..memory };
        let s = format_memory_for_prompt(&typed, MemoryClarity::Clear, 0.5).unwrap();
        assert!(s.contains("Player: \"Return to hub\""));
    }

    #[test]
    fn gone_returns_none() {
        let memory = RetrievedMemory {
            content: "Forgotten content.".to_string(),
            timestamp: now_secs(),
            topic: None,
            speaker: Some("NPC".to_string()),
            input_mode: None,
        };
        assert!(format_memory_for_prompt(&memory, MemoryClarity::Gone, 0.0).is_none());
    }

    #[test]
    fn clear_and_fuzzy_include_full_content() {
        let memory = RetrievedMemory {
            content: "Full content here.".to_string(),
            timestamp: now_secs() - 3600, // 1 hour ago
            topic: None,
            speaker: Some("Sarah".to_string()),
            input_mode: None,
        };

        let clear = format_memory_for_prompt(&memory, MemoryClarity::Clear, 0.7).unwrap();
        assert!(clear.contains("[clear memory]"));
        assert!(clear.contains("Sarah: \"Full content here.\""));

        let fuzzy = format_memory_for_prompt(&memory, MemoryClarity::Fuzzy, 0.5).unwrap();
        assert!(fuzzy.contains("[fuzzy memory]"));
        assert!(fuzzy.contains("Sarah: \"Full content here.\""));
    }

    #[test]
    fn time_formatting_hours() {
        let memory = RetrievedMemory {
            content: "Test.".to_string(),
            timestamp: now_secs() - 3600 * 3, // 3 hours ago
            topic: None,
            speaker: None,
            input_mode: None,
        };
        let result = format_memory_for_prompt(&memory, MemoryClarity::Crystal, 0.95).unwrap();
        assert!(result.contains("3 hours ago"));
    }
}
