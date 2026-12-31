//! Dialogue frame storage with witness support.
//!
//! Stores exact script lines, LLM-generated dialogue, and player inputs as
//! separate frame kinds with appropriate witness metadata.

use serde::{Deserialize, Serialize};

use crate::memory::engine::lifecycle::MemoryStore;
use crate::memory::error::Result;
use crate::memory::frame::builder::FrameBuilder;
use crate::memory::frame::kinds::AgenticFrameKind;

/// A dialogue event to be stored in memory.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum DialogueFrame {
    /// Exact script text from Ink.
    Exact {
        speaker: String,
        text: String,
        #[serde(default)]
        beat: Option<String>,
        #[serde(default)]
        internal: Option<String>,
        #[serde(default)]
        expression: Option<String>,
        /// Display name of who this line was directed at ("player" or a
        /// character). None on frames written before multi-party addressing.
        #[serde(default)]
        addressee: Option<String>,
    },
    /// LLM-generated dialogue from a beat.
    Generated {
        speaker: String,
        beat: String,
        context_hash: u64,
        #[serde(default)]
        addressee: Option<String>,
    },
    /// Player-typed or player-selected input.
    PlayerInput {
        text: String,
        input_mode: String,
        #[serde(default)]
        addressee: Option<String>,
    },
}

/// The `input_mode` of a player line that was a clicked story button rather
/// than something the player said (typed, picked from the wheel, dictated).
pub const CHOICE_INPUT_MODE: &str = "choice";

/// Was this player line a button click? `None` (an unreadable payload, or a
/// frame that is not player input) reads as "said" — the safe default: a line
/// is only ever demoted to an action on positive evidence.
#[must_use]
pub fn is_choice_input_mode(input_mode: Option<&str>) -> bool {
    input_mode.is_some_and(|m| m.trim().eq_ignore_ascii_case(CHOICE_INPUT_MODE))
}

/// How a stored player line reads back, in every prompt and transcript:
/// `Player` for something they said, `Player chose` for a button they
/// clicked. A choice is a decision the player made — worth remembering — but
/// a menu label ("Return to hub") is not a sentence they spoke, and rendering
/// it as one made characters quote button text back at the player.
///
/// Read-side only: the frame on disk is unchanged (`input_mode: "choice"` has
/// been in the payload all along), so this repairs existing stores too.
#[must_use]
pub fn player_line_label(input_mode: Option<&str>) -> &'static str {
    if is_choice_input_mode(input_mode) {
        "Player chose"
    } else {
        "Player"
    }
}

impl MemoryStore {
    /// How a stored player line was entered — `"keyboard"`, `"wheel"`,
    /// `"voice"` or `"choice"` — read from the frame's payload. `None` for a
    /// frame that is not player input, or whose payload cannot be read.
    pub fn player_input_mode(&mut self, frame_id: u64) -> Option<String> {
        let is_input = self
            .frame_by_id(frame_id)
            .ok()
            .is_some_and(|f| f.kind.as_deref() == Some(AgenticFrameKind::PlayerInput.to_kind_string()));
        if !is_input {
            return None;
        }
        match self.frame_payload_json::<DialogueFrame>(frame_id) {
            Ok(DialogueFrame::PlayerInput { input_mode, .. }) => Some(input_mode),
            _ => None,
        }
    }

    /// Store a dialogue frame with the given witnesses.
    ///
    /// Uses the appropriate [`AgenticFrameKind`] based on the variant:
    /// - `Exact` / `Generated` → [`Utterance`](AgenticFrameKind::Utterance)
    /// - `PlayerInput` → [`PlayerInput`](AgenticFrameKind::PlayerInput)
    ///
    /// Returns the new frame's id (via [`put_frame`](MemoryStore::put_frame));
    /// the frame is durable and visible when this returns. The dialogue text
    /// is stored once, as the frame's `search_text`; the JSON payload keeps
    /// the structured fields (speaker, beat, addressee, …) without a second
    /// copy of the text.
    pub fn put_dialogue(&mut self, dialogue: DialogueFrame, witnesses: &[&str]) -> Result<u64> {
        let (kind, search, speaker_meta, beat_meta, addressee_meta) = match &dialogue {
            DialogueFrame::Exact {
                speaker,
                text,
                beat,
                addressee,
                ..
            } => (
                AgenticFrameKind::Utterance,
                text.clone(),
                Some(speaker.clone()),
                beat.clone(),
                addressee.clone(),
            ),
            DialogueFrame::Generated {
                speaker,
                beat,
                addressee,
                ..
            } => (
                AgenticFrameKind::Utterance,
                beat.clone(),
                Some(speaker.clone()),
                Some(beat.clone()),
                addressee.clone(),
            ),
            DialogueFrame::PlayerInput {
                text, addressee, ..
            } => (
                AgenticFrameKind::PlayerInput,
                text.clone(),
                None,
                None,
                addressee.clone(),
            ),
        };

        // R1: the text lives once, in `search_text`. The payload keeps the
        // structured fields with the text field blanked; readers rehydrate
        // through `dialogue_payload`.
        let stored = dialogue.without_text();
        let mut builder = FrameBuilder::new(kind)
            .payload_json(&stored)?
            .search_text(&search);

        if let Some(speaker) = speaker_meta {
            builder = builder.tag("speaker", &speaker);
        }

        if let Some(beat) = beat_meta {
            builder = builder.extra("agentic:beat", &beat);
        }

        if let Some(addressee) = addressee_meta {
            builder = builder.extra("agentic:addressee", &addressee);
        }

        if witnesses.is_empty() {
            builder = builder.public();
        } else {
            builder = builder.witnessed_by(witnesses);
        }

        self.put_frame(builder.build())
    }

    /// Read a dialogue frame's payload with its text restored from the
    /// frame's `search_text` (the single stored copy). The inverse of
    /// [`put_dialogue`](MemoryStore::put_dialogue).
    pub fn dialogue_payload(&mut self, frame_id: u64) -> Result<DialogueFrame> {
        let text = self
            .frame_by_id(frame_id)?
            .search_text
            .clone()
            .unwrap_or_default();
        let payload: DialogueFrame = self.frame_payload_json(frame_id)?;
        Ok(payload.with_text(text))
    }
}

impl DialogueFrame {
    /// The text that is stored as the frame's `search_text`.
    #[must_use]
    pub fn text(&self) -> &str {
        match self {
            DialogueFrame::Exact { text, .. } => text,
            DialogueFrame::Generated { beat, .. } => beat,
            DialogueFrame::PlayerInput { text, .. } => text,
        }
    }

    /// A copy with the searchable text blanked — the on-disk payload shape.
    #[must_use]
    pub fn without_text(&self) -> Self {
        self.clone().with_text(String::new())
    }

    /// A copy with the searchable text replaced.
    #[must_use]
    pub fn with_text(mut self, value: String) -> Self {
        match &mut self {
            DialogueFrame::Exact { text, .. } => *text = value,
            DialogueFrame::Generated { beat, .. } => *beat = value,
            DialogueFrame::PlayerInput { text, .. } => *text = value,
        }
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::engine::lifecycle::MemoryStore;
    use crate::memory::frame::FrameStatus;

    #[test]
    fn put_dialogue_returns_the_frame_id_and_stores_text_once() {
        // The embedding cache is keyed by frame id: put_dialogue must return
        // the dense id the frame was appended under, and the text must live
        // in search_text only (the payload keeps the structured fields).
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_id.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        let id = store
            .put_dialogue(
                DialogueFrame::Exact {
                    speaker: "guard".to_string(),
                    text: "Quiet tonight.".to_string(),
                    beat: Some("greets".to_string()),
                    internal: None,
                    expression: None,
                    addressee: None,
                },
                &["guard", "player"],
            )
            .unwrap();
        assert_eq!(id, 0);
        assert_eq!(store.frame_count(), 1);
        let frame = store.frame_by_id(id).unwrap();
        assert_eq!(frame.search_text.as_deref(), Some("Quiet tonight."));
        let raw = store.frame_payload(id).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("Quiet tonight."));
        match store.dialogue_payload(id).unwrap() {
            DialogueFrame::Exact { text, beat, speaker, .. } => {
                assert_eq!(text, "Quiet tonight.");
                assert_eq!(beat.as_deref(), Some("greets"));
                assert_eq!(speaker, "guard");
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn dialogue_exact_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_dialogue.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store
            .put_dialogue(
                DialogueFrame::Exact {
                    speaker: "detective".to_string(),
                    text: "I found a clue!".to_string(),
                    beat: None,
                    internal: None,
                    expression: None,
                    addressee: None,
                },
                &["detective", "player"],
            )
            .unwrap();

        let frame = store.frame_by_id(0).unwrap();
        assert_eq!(frame.kind.as_deref(), Some("agentic:dialogue:utterance"));
        assert_eq!(frame.status, FrameStatus::Active);
        assert!(frame.visible_to("detective"));
        assert!(frame.visible_to("player"));
        assert!(!frame.visible_to("wizard"));

        let payload: DialogueFrame = store.dialogue_payload(0).unwrap();
        match payload {
            DialogueFrame::Exact { speaker, text, .. } => {
                assert_eq!(speaker, "detective");
                assert_eq!(text, "I found a clue!");
            }
            _ => panic!("expected Exact variant"),
        }
    }

    #[test]
    fn dialogue_addressee_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_addressee.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store
            .put_dialogue(
                DialogueFrame::Exact {
                    speaker: "Vasquez".to_string(),
                    text: "Leave him alone.".to_string(),
                    beat: None,
                    internal: None,
                    expression: None,
                    addressee: Some("Briggs".to_string()),
                },
                &["guard", "prisoner_b", "player"],
            )
            .unwrap();

        let frame = store.frame_by_id(0).unwrap();
        assert_eq!(
            frame.extra_metadata.get("agentic:addressee").map(String::as_str),
            Some("Briggs")
        );

        let payload: DialogueFrame = store.dialogue_payload(0).unwrap();
        match payload {
            DialogueFrame::Exact { addressee, .. } => {
                assert_eq!(addressee.as_deref(), Some("Briggs"));
            }
            _ => panic!("expected Exact variant"),
        }
    }

    #[test]
    fn dialogue_legacy_payload_without_addressee_deserializes() {
        // Frames written before multi-party addressing have no addressee key;
        // serde(default) must map them to None so old .mv2 files keep loading.
        let legacy_json = r#"{"Exact":{"speaker":"detective","text":"Old line."}}"#;
        let payload: DialogueFrame = serde_json::from_str(legacy_json).unwrap();
        match payload {
            DialogueFrame::Exact {
                speaker,
                addressee,
                beat,
                ..
            } => {
                assert_eq!(speaker, "detective");
                assert_eq!(addressee, None);
                assert_eq!(beat, None);
            }
            _ => panic!("expected Exact variant"),
        }

        let legacy_input = r#"{"PlayerInput":{"text":"hello","input_mode":"keyboard"}}"#;
        let payload: DialogueFrame = serde_json::from_str(legacy_input).unwrap();
        match payload {
            DialogueFrame::PlayerInput { addressee, .. } => assert_eq!(addressee, None),
            _ => panic!("expected PlayerInput variant"),
        }
    }

    #[test]
    fn dialogue_player_input() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_player_input.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store
            .put_dialogue(
                DialogueFrame::PlayerInput {
                    text: "I'll investigate the office".to_string(),
                    input_mode: "keyboard".to_string(),
                    addressee: None,
                },
                &["detective", "player"],
            )
            .unwrap();

        let frame = store.frame_by_id(0).unwrap();
        assert_eq!(frame.kind.as_deref(), Some("agentic:dialogue:input"));
    }

    #[test]
    fn dialogue_public_when_no_witnesses() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_dialogue_public.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store
            .put_dialogue(
                DialogueFrame::Exact {
                    speaker: "narrator".to_string(),
                    text: "The sun sets.".to_string(),
                    beat: None,
                    internal: None,
                    expression: None,
                    addressee: None,
                },
                &[],
            )
            .unwrap();

        let frame = store.frame_by_id(0).unwrap();
        assert_eq!(frame.witness_mode(), "public");
        assert!(frame.visible_to("anyone"));
    }

    /// The input mode is read back from the payload — only for player input —
    /// and a button click is the one mode that reads back as an action.
    #[test]
    fn player_input_mode_reads_back_and_labels_choices_as_actions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_input_mode.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        let typed = store
            .put_dialogue(
                DialogueFrame::PlayerInput {
                    text: "I'm James".to_string(),
                    input_mode: "keyboard".to_string(),
                    addressee: None,
                },
                &["sarah"],
            )
            .unwrap();
        let clicked = store
            .put_dialogue(
                DialogueFrame::PlayerInput {
                    text: "Return to hub".to_string(),
                    input_mode: "choice".to_string(),
                    addressee: None,
                },
                &["sarah"],
            )
            .unwrap();
        let spoken = store
            .put_dialogue(
                DialogueFrame::Exact {
                    speaker: "sarah".to_string(),
                    text: "Hello.".to_string(),
                    beat: None,
                    internal: None,
                    expression: None,
                    addressee: None,
                },
                &["sarah"],
            )
            .unwrap();

        assert_eq!(store.player_input_mode(typed).as_deref(), Some("keyboard"));
        assert_eq!(store.player_input_mode(clicked).as_deref(), Some("choice"));
        assert_eq!(store.player_input_mode(spoken), None, "not player input");
        assert_eq!(store.player_input_mode(99), None, "no such frame");

        assert_eq!(player_line_label(Some("choice")), "Player chose");
        for said in [Some("keyboard"), Some("wheel"), Some("voice"), Some("text"), None] {
            assert_eq!(player_line_label(said), "Player", "{said:?}");
            assert!(!is_choice_input_mode(said));
        }
        assert!(is_choice_input_mode(Some(" Choice ")));
    }
}
