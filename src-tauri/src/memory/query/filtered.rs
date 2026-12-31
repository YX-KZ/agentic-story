//! Visibility-filtered timeline queries using the witness system.
//!
//! Wraps [`timeline()`](crate::memory::engine::lifecycle::MemoryStore::timeline)
//! with per-character visibility filtering via [`Frame::visible_to`].

use crate::memory::engine::lifecycle::MemoryStore;
use crate::memory::frame::FrameStatus;
use crate::memory::query::timeline::{TimelineEntry, TimelineQuery};

impl MemoryStore {
    /// Query timeline filtered to only frames visible to a specific character.
    #[must_use]
    pub fn timeline_filtered(&self, character: &str, query: &TimelineQuery) -> Vec<TimelineEntry> {
        let status = query.status_filter.unwrap_or(FrameStatus::Active);

        let iter: Box<dyn Iterator<Item = _>> = if query.reverse {
            Box::new(self.frames.iter().rev())
        } else {
            Box::new(self.frames.iter())
        };

        iter.filter(|f| f.status == status)
            .filter(|f| f.visible_to(character))
            .filter(|f| {
                if let Some(since) = query.since {
                    f.timestamp >= since
                } else {
                    true
                }
            })
            .filter(|f| {
                if let Some(until) = query.until {
                    f.timestamp <= until
                } else {
                    true
                }
            })
            .filter(|f| {
                if let Some(ref prefix) = query.kind_prefix {
                    f.kind
                        .as_deref()
                        .map_or(false, |k| k.starts_with(prefix.as_str()))
                } else {
                    true
                }
            })
            .filter(|f| {
                if let Some(ref tag) = query.tag_filter {
                    f.tags.iter().any(|t| t == tag)
                } else {
                    true
                }
            })
            .map(|f| TimelineEntry {
                frame_id: f.id,
                timestamp: f.timestamp,
                kind: f.kind.clone(),
                search_text: f.search_text.clone(),
                speaker: f.speaker_tag().map(String::from),
                story_id: f
                    .extra_metadata
                    .get(crate::memory::constants::STORY_ID_KEY)
                    .cloned(),
            })
            .take(query.limit.unwrap_or(usize::MAX))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::engine::lifecycle::MemoryStore;
    use crate::memory::frame::builder::FrameBuilder;
    use crate::memory::frame::kinds::AgenticFrameKind;

    #[test]
    fn witness_isolation_in_timeline() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_filtered.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        // Private conversation between detective and player
        store
            .put_frame(
                FrameBuilder::new(AgenticFrameKind::Utterance)
                    .payload(b"secret clue")
                    .search_text("secret clue found")
                    .witnessed_by(&["detective", "player"])
                    .build(),
            )
            .unwrap();

        // Public narration
        store
            .put_frame(
                FrameBuilder::new(AgenticFrameKind::Narration)
                    .payload(b"the sun sets")
                    .search_text("the sun sets")
                    .public()
                    .build(),
            )
            .unwrap();

        // System event
        store
            .put_frame(
                FrameBuilder::new(AgenticFrameKind::SessionStart)
                    .payload(b"session")
                    .system_only()
                    .build(),
            )
            .unwrap();


        let query = TimelineQuery::default();

        // Detective sees private + public = 2
        let detective_view = store.timeline_filtered("detective", &query);
        assert_eq!(detective_view.len(), 2);

        // Wizard sees only public = 1
        let wizard_view = store.timeline_filtered("wizard", &query);
        assert_eq!(wizard_view.len(), 1);

        // Player sees private + public = 2
        let player_view = store.timeline_filtered("player", &query);
        assert_eq!(player_view.len(), 2);

        // Unfiltered timeline sees all 3
        let all = store.timeline(&query);
        assert_eq!(all.len(), 3);
    }

    #[test]
    fn filtered_with_kind_prefix() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_filtered_kind.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store
            .put_frame(
                FrameBuilder::new(AgenticFrameKind::Utterance)
                    .payload(b"dialogue")
                    .witnessed_by(&["npc"])
                    .build(),
            )
            .unwrap();
        store
            .put_frame(
                FrameBuilder::new(AgenticFrameKind::Fact)
                    .payload(b"fact")
                    .witnessed_by(&["npc"])
                    .build(),
            )
            .unwrap();

        let query = TimelineQuery {
            kind_prefix: Some("agentic:dialogue:".to_string()),
            ..Default::default()
        };
        let npc_dialogue = store.timeline_filtered("npc", &query);
        assert_eq!(npc_dialogue.len(), 1);
    }
}
