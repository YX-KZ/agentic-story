//! Typed frame kinds for Agentic Story domain concepts.
//!
//! Maps each domain type to a hierarchical kind string (e.g. `"agentic:dialogue:utterance"`).
//! All variants are defined upfront — unused ones cost nothing.

/// Domain-typed frame kinds for Agentic Story.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AgenticFrameKind {
    // Story state
    /// Serialised Ink engine state.
    InkState,
    /// Ink checkpoint.
    InkCheckpoint,

    // Game primitives
    /// Full game state snapshot.
    GameState,
    /// Card deck snapshot.
    DeckSnapshot,
    /// Board state snapshot.
    BoardSnapshot,
    /// Single turn record.
    TurnRecord,

    // Dialogue
    /// Character utterance (exact or generated).
    Utterance,
    /// Player input text.
    PlayerInput,
    /// Narration text (no speaker).
    Narration,

    // Character memory
    /// Entity-slot-value fact.
    Fact,
    /// Relationship dimension value.
    Relationship,
    /// Witness record (who saw what).
    Witness,
    /// LLM-summarised belief.
    Belief,
    /// Memory horizon signpost (playthrough boundary). System-only marker;
    /// recall in horizon-respecting scope modes skips same-story frames
    /// older than the latest marker. Carries `agentic:story_id`.
    HorizonMarker,
    /// Authored salient memory (`# memory_event:` tag) — a significant
    /// moment recorded as third-person prose, witnessed like dialogue.
    MemoryEvent,
    /// Automatic session outcome: completed vs. left partway, plus the last
    /// knot location. Witnessed by session participants.
    SessionOutcome,
    /// LLM-written playthrough performance summary generated at story END.
    /// Witnessed by session participants.
    MemorySummary,

    // Media
    /// Media file selection record.
    MediaSelection,
    /// Generated image record.
    GeneratedImage,

    // System
    /// Session start marker.
    SessionStart,
    /// Session end marker.
    SessionEnd,
}

impl AgenticFrameKind {
    /// Convert to the canonical kind string stored in frames.
    #[must_use]
    pub fn to_kind_string(self) -> &'static str {
        match self {
            Self::InkState => "agentic:ink:state",
            Self::InkCheckpoint => "agentic:ink:checkpoint",
            Self::GameState => "agentic:game:state",
            Self::DeckSnapshot => "agentic:game:deck",
            Self::BoardSnapshot => "agentic:game:board",
            Self::TurnRecord => "agentic:game:turn",
            Self::Utterance => "agentic:dialogue:utterance",
            Self::PlayerInput => "agentic:dialogue:input",
            Self::Narration => "agentic:dialogue:narration",
            Self::Fact => "agentic:memory:fact",
            Self::Relationship => "agentic:memory:relationship",
            Self::Witness => "agentic:memory:witness",
            Self::Belief => "agentic:memory:belief",
            Self::HorizonMarker => "agentic:memory:horizon",
            Self::MemoryEvent => "agentic:memory:event",
            Self::SessionOutcome => "agentic:memory:outcome",
            Self::MemorySummary => "agentic:memory:summary",
            Self::MediaSelection => "agentic:media:selection",
            Self::GeneratedImage => "agentic:media:generated",
            Self::SessionStart => "agentic:system:session_start",
            Self::SessionEnd => "agentic:system:session_end",
        }
    }

    /// Returns true for "salient" kinds: authored memory events, session
    /// outcomes, and playthrough summaries. Salient frames are exempt from
    /// recency decay in semantic recall and are the only frames an authored
    /// `# memory_recall:` query may anchor on.
    #[must_use]
    pub fn is_salient(self) -> bool {
        matches!(
            self,
            Self::MemoryEvent | Self::SessionOutcome | Self::MemorySummary
        )
    }

    /// Parse a kind string back into a typed variant.
    #[must_use]
    pub fn from_kind_string(s: &str) -> Option<Self> {
        match s {
            "agentic:ink:state" => Some(Self::InkState),
            "agentic:ink:checkpoint" => Some(Self::InkCheckpoint),
            "agentic:game:state" => Some(Self::GameState),
            "agentic:game:deck" => Some(Self::DeckSnapshot),
            "agentic:game:board" => Some(Self::BoardSnapshot),
            "agentic:game:turn" => Some(Self::TurnRecord),
            "agentic:dialogue:utterance" => Some(Self::Utterance),
            "agentic:dialogue:input" => Some(Self::PlayerInput),
            "agentic:dialogue:narration" => Some(Self::Narration),
            "agentic:memory:fact" => Some(Self::Fact),
            "agentic:memory:relationship" => Some(Self::Relationship),
            "agentic:memory:witness" => Some(Self::Witness),
            "agentic:memory:belief" => Some(Self::Belief),
            "agentic:memory:horizon" => Some(Self::HorizonMarker),
            "agentic:memory:event" => Some(Self::MemoryEvent),
            "agentic:memory:outcome" => Some(Self::SessionOutcome),
            "agentic:memory:summary" => Some(Self::MemorySummary),
            "agentic:media:selection" => Some(Self::MediaSelection),
            "agentic:media:generated" => Some(Self::GeneratedImage),
            "agentic:system:session_start" => Some(Self::SessionStart),
            "agentic:system:session_end" => Some(Self::SessionEnd),
            _ => None,
        }
    }
}

/// Canonical kind strings for salient memories (see [`AgenticFrameKind::is_salient`]).
pub const SALIENT_KINDS: [&str; 3] = [
    "agentic:memory:event",
    "agentic:memory:outcome",
    "agentic:memory:summary",
];

/// String-level check for salient kinds (for code holding raw kind strings).
#[must_use]
pub fn is_salient_kind(kind: &str) -> bool {
    SALIENT_KINDS.contains(&kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kind_roundtrip_all_variants() {
        let variants = [
            AgenticFrameKind::InkState,
            AgenticFrameKind::InkCheckpoint,
            AgenticFrameKind::GameState,
            AgenticFrameKind::DeckSnapshot,
            AgenticFrameKind::BoardSnapshot,
            AgenticFrameKind::TurnRecord,
            AgenticFrameKind::Utterance,
            AgenticFrameKind::PlayerInput,
            AgenticFrameKind::Narration,
            AgenticFrameKind::Fact,
            AgenticFrameKind::Relationship,
            AgenticFrameKind::Witness,
            AgenticFrameKind::Belief,
            AgenticFrameKind::HorizonMarker,
            AgenticFrameKind::MemoryEvent,
            AgenticFrameKind::SessionOutcome,
            AgenticFrameKind::MemorySummary,
            AgenticFrameKind::MediaSelection,
            AgenticFrameKind::GeneratedImage,
            AgenticFrameKind::SessionStart,
            AgenticFrameKind::SessionEnd,
        ];

        for variant in variants {
            let s = variant.to_kind_string();
            let parsed = AgenticFrameKind::from_kind_string(s);
            assert_eq!(parsed, Some(variant), "roundtrip failed for {s}");
        }
    }

    #[test]
    fn unknown_kind_returns_none() {
        assert_eq!(AgenticFrameKind::from_kind_string("unknown:kind"), None);
        assert_eq!(AgenticFrameKind::from_kind_string(""), None);
    }

    #[test]
    fn salient_kinds_match_enum() {
        for kind in SALIENT_KINDS {
            let variant = AgenticFrameKind::from_kind_string(kind)
                .unwrap_or_else(|| panic!("SALIENT_KINDS entry {kind} has no enum variant"));
            assert!(variant.is_salient(), "{kind} should be salient");
            assert!(is_salient_kind(kind));
        }
        assert!(!is_salient_kind("agentic:dialogue:utterance"));
        assert!(!is_salient_kind("agentic:memory:fact"));
        assert!(!is_salient_kind("agentic:memory:horizon"));
        assert!(!AgenticFrameKind::Utterance.is_salient());
    }
}
