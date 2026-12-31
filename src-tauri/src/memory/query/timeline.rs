//! Timeline queries with kind-prefix and tag filtering.
//!
//! Provides chronological iteration over frames with optional filters
//! for kind prefix, tag values, time range, and status.

use crate::memory::constants::STORY_ID_KEY;
use crate::memory::dialogue::storage::is_choice_input_mode;
use crate::memory::engine::lifecycle::MemoryStore;
use crate::memory::frame::{Frame, FrameId, FrameStatus};

/// Configuration for a timeline query.
#[derive(Debug, Clone, Default)]
pub struct TimelineQuery {
    /// Maximum number of entries to return.
    pub limit: Option<usize>,
    /// Only include frames with timestamp >= this value.
    pub since: Option<i64>,
    /// Only include frames with timestamp <= this value.
    pub until: Option<i64>,
    /// Return results in reverse chronological order.
    pub reverse: bool,
    /// Only include frames whose kind starts with this prefix.
    pub kind_prefix: Option<String>,
    /// Only include frames that have this tag string.
    pub tag_filter: Option<String>,
    /// Filter by frame status (default: Active only).
    pub status_filter: Option<FrameStatus>,
}

/// A single entry in a timeline query result.
#[derive(Debug, Clone)]
pub struct TimelineEntry {
    pub frame_id: FrameId,
    pub timestamp: i64,
    pub kind: Option<String>,
    pub search_text: Option<String>,
    /// Who spoke this frame (`Frame::speaker_tag`). `None` for player input and
    /// narration. Load-bearing: a character store holds lines other characters
    /// spoke, so a caller with no speaker cannot honestly render the entry.
    pub speaker: Option<String>,
    /// The `agentic:story_id` stamp, if the frame carries one. Load-bearing
    /// like `speaker`: character stores are cross-story, and callers need
    /// provenance both to gate session outcomes to the story they belong to
    /// and to label cross-story memories "another adventure" at render time.
    /// `None` on frames written before stamping landed (2026-06-12).
    pub story_id: Option<String>,
}

impl MemoryStore {
    /// Query frames as a timeline with optional filters.
    #[must_use]
    pub fn timeline(&self, query: &TimelineQuery) -> Vec<TimelineEntry> {
        self.timeline_scoped(query, None)
    }

    /// Scope-aware timeline: skips frames hidden by the recall scope filter.
    /// Server-side because scope is a compound provenance×horizon rule over
    /// the store's marker history — callers can't reconstruct it from
    /// entries. (`speaker` and `story_id` ARE carried — see the field notes —
    /// but a lone story_id can't tell a caller where the horizon marker sat.)
    #[must_use]
    pub fn timeline_scoped(
        &self,
        query: &TimelineQuery,
        scope: Option<&crate::memory::recall_scope::ScopeFilter>,
    ) -> Vec<TimelineEntry> {
        let iter: Box<dyn Iterator<Item = _>> = if query.reverse {
            Box::new(self.frames.iter().rev())
        } else {
            Box::new(self.frames.iter())
        };

        iter.filter(|f| timeline_matches(f, query, scope))
            .map(timeline_entry)
            .take(query.limit.unwrap_or(usize::MAX))
            .collect()
    }

    /// The scope-aware timeline of what was SAID: like
    /// [`timeline_scoped`](Self::timeline_scoped), minus the player's button
    /// clicks (`input_mode: "choice"`).
    ///
    /// For the "newest lines" and chronological fallbacks, which quote
    /// entries back as speech. A menu label is not something the player
    /// said, and a store's tail is often nothing but labels ("Return to
    /// hub") — unfiltered, those took every slot of a small `limit` and the
    /// character recalled only buttons. The filter runs BEFORE the limit for
    /// that reason, and it is read-side only: the frames stay on disk and
    /// every other read path renders them as actions (`Player chose: …`).
    ///
    /// `&mut self` because the input mode lives in the frame payload; only
    /// player-input frames that pass every other filter are read.
    pub fn timeline_spoken(
        &mut self,
        query: &TimelineQuery,
        scope: Option<&crate::memory::recall_scope::ScopeFilter>,
    ) -> Vec<TimelineEntry> {
        let limit = query.limit.unwrap_or(usize::MAX);
        let count = self.frames.len();
        let mut entries = Vec::new();
        for step in 0..count {
            if entries.len() >= limit {
                break;
            }
            let index = if query.reverse { count - 1 - step } else { step };
            let frame = &self.frames[index];
            if !timeline_matches(frame, query, scope) {
                continue;
            }
            let entry = timeline_entry(frame);
            if is_choice_input_mode(self.player_input_mode(entry.frame_id).as_deref()) {
                continue;
            }
            entries.push(entry);
        }
        entries
    }
}

/// Does `frame` pass every filter of `query` (and the recall scope)?
fn timeline_matches(
    frame: &Frame,
    query: &TimelineQuery,
    scope: Option<&crate::memory::recall_scope::ScopeFilter>,
) -> bool {
    frame.status == query.status_filter.unwrap_or(FrameStatus::Active)
        && scope.map_or(true, |s| !s.hides(frame))
        && query.since.map_or(true, |since| frame.timestamp >= since)
        && query.until.map_or(true, |until| frame.timestamp <= until)
        && query.kind_prefix.as_deref().map_or(true, |prefix| {
            frame.kind.as_deref().is_some_and(|k| k.starts_with(prefix))
        })
        && query
            .tag_filter
            .as_ref()
            .map_or(true, |tag| frame.tags.iter().any(|t| t == tag))
}

fn timeline_entry(frame: &Frame) -> TimelineEntry {
    TimelineEntry {
        frame_id: frame.id,
        timestamp: frame.timestamp,
        kind: frame.kind.clone(),
        search_text: frame.search_text.clone(),
        speaker: frame.speaker_tag().map(String::from),
        story_id: frame.extra_metadata.get(STORY_ID_KEY).cloned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::engine::lifecycle::MemoryStore;
    use crate::memory::frame::builder::FrameBuilder;
    use crate::memory::frame::kinds::AgenticFrameKind;

    fn create_test_store() -> (tempfile::TempDir, MemoryStore) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_timeline.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        // Insert frames with different kinds
        store
            .put_frame(
                FrameBuilder::new(AgenticFrameKind::Utterance)
                    .payload(b"hello")
                    .search_text("hello world")
                    .tag("speaker", "detective")
                    .build(),
            )
            .unwrap();
        store
            .put_frame(
                FrameBuilder::new(AgenticFrameKind::Fact)
                    .payload(b"fact data")
                    .search_text("npc mood")
                    .build(),
            )
            .unwrap();
        store
            .put_frame(
                FrameBuilder::new(AgenticFrameKind::Utterance)
                    .payload(b"goodbye")
                    .search_text("farewell")
                    .tag("speaker", "player")
                    .build(),
            )
            .unwrap();

        (dir, store)
    }

    #[test]
    fn timeline_all_frames() {
        let (_dir, store) = create_test_store();
        let entries = store.timeline(&TimelineQuery::default());
        assert_eq!(entries.len(), 3);
    }

    /// A character store holds lines other characters spoke (witness scoping),
    /// so a timeline entry without its speaker cannot be rendered honestly —
    /// the frontend used to label every one of them as the recalling
    /// character's own words.
    #[test]
    fn timeline_entries_carry_the_speaker_tag() {
        let (_dir, store) = create_test_store();
        let entries = store.timeline(&TimelineQuery::default());
        assert_eq!(entries[0].speaker.as_deref(), Some("detective"));
        assert_eq!(entries[1].speaker, None, "a fact frame has no speaker");
        assert_eq!(entries[2].speaker.as_deref(), Some("player"));
    }

    #[test]
    fn timeline_kind_prefix_filter() {
        let (_dir, store) = create_test_store();
        let entries = store.timeline(&TimelineQuery {
            kind_prefix: Some("agentic:dialogue:".to_string()),
            ..Default::default()
        });
        assert_eq!(entries.len(), 2);

        let entries = store.timeline(&TimelineQuery {
            kind_prefix: Some("agentic:memory:".to_string()),
            ..Default::default()
        });
        assert_eq!(entries.len(), 1);
    }

    #[test]
    fn timeline_with_limit() {
        let (_dir, store) = create_test_store();
        let entries = store.timeline(&TimelineQuery {
            limit: Some(2),
            ..Default::default()
        });
        assert_eq!(entries.len(), 2);
    }

    #[test]
    fn timeline_reverse() {
        let (_dir, store) = create_test_store();
        let entries = store.timeline(&TimelineQuery {
            reverse: true,
            ..Default::default()
        });
        assert_eq!(entries.len(), 3);
        // Reverse: last frame first
        assert_eq!(entries[0].frame_id, 2);
        assert_eq!(entries[2].frame_id, 0);
    }

    #[test]
    fn timeline_tag_filter() {
        let (_dir, store) = create_test_store();
        let entries = store.timeline(&TimelineQuery {
            tag_filter: Some("speaker:detective".to_string()),
            ..Default::default()
        });
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].search_text.as_deref(), Some("hello world"));
    }

    #[test]
    fn timeline_scoped_filters_frames() {
        use crate::memory::constants::STORY_ID_KEY;
        use crate::memory::recall_scope::{ScopeFilter, ScopeMode};

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_timeline_scope.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store.set_ambient_story_id("story_p");
        store
            .put_frame(
                crate::memory::frame::FrameInsert::new(b"p before".to_vec())
                    .kind("agentic:dialogue:utterance")
                    .search_text("p before"),
            )
            .unwrap();
        let marker = FrameBuilder::new(AgenticFrameKind::HorizonMarker)
            .payload(b"s")
            .system_only()
            .build();
        store.put_frame(marker).unwrap();
        store
            .put_frame(
                crate::memory::frame::FrameInsert::new(b"p after".to_vec())
                    .kind("agentic:dialogue:utterance")
                    .search_text("p after"),
            )
            .unwrap();
        store.set_ambient_story_id("story_q");
        store
            .put_frame(
                crate::memory::frame::FrameInsert::new(b"q old".to_vec())
                    .kind("agentic:dialogue:utterance")
                    .search_text("q old")
                    .meta(STORY_ID_KEY, "story_q"),
            )
            .unwrap();

        let query = TimelineQuery {
            kind_prefix: Some("agentic:dialogue:".to_string()),
            ..Default::default()
        };

        // Unscoped sees all three dialogue frames.
        assert_eq!(store.timeline(&query).len(), 3);

        // Horizon scope for P hides only the pre-marker P frame.
        let scope = ScopeFilter::resolve(&store, ScopeMode::Horizon, "story_p");
        let scoped: Vec<String> = store
            .timeline_scoped(&query, Some(&scope))
            .into_iter()
            .filter_map(|e| e.search_text)
            .collect();
        assert_eq!(scoped, vec!["p after".to_string(), "q old".to_string()]);
    }

    /// Entries carry the frame's story_id stamp — callers gate outcomes to
    /// the current story and label cross-story memories with it. Unstamped
    /// frames (pre-2026-06 stores) surface as None.
    #[test]
    fn timeline_entries_carry_the_story_id_stamp() {
        let (_dir, mut store) = create_test_store(); // 3 unstamped frames
        store.set_ambient_story_id("story_p");
        store
            .put_frame(
                FrameBuilder::new(AgenticFrameKind::SessionOutcome)
                    .payload(b"o")
                    .search_text("The player left this adventure partway through.")
                    .build(),
            )
            .unwrap();

        let entries = store.timeline(&TimelineQuery::default());
        assert_eq!(entries[0].story_id, None, "legacy frame has no stamp");
        assert_eq!(
            entries[3].story_id.as_deref(),
            Some("story_p"),
            "ambient story id rides into the entry"
        );
    }

    /// The live symptom this pins: a store whose tail is button clicks. The
    /// "newest 3" a reunion quotes back must be the newest three things
    /// that were SAID — the buttons are skipped before the limit is applied,
    /// and they are still on disk for every other read path.
    #[test]
    fn timeline_spoken_skips_button_clicks_before_the_limit() {
        use crate::memory::dialogue::storage::DialogueFrame;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_timeline_spoken.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        let say = |store: &mut MemoryStore, speaker: &str, text: &str| {
            store
                .put_dialogue(
                    DialogueFrame::Exact {
                        speaker: speaker.to_string(),
                        text: text.to_string(),
                        beat: None,
                        internal: None,
                        expression: None,
                        addressee: None,
                    },
                    &["sarah", "player"],
                )
                .unwrap();
        };
        let input = |store: &mut MemoryStore, text: &str, mode: &str| {
            store
                .put_dialogue(
                    DialogueFrame::PlayerInput {
                        text: text.to_string(),
                        input_mode: mode.to_string(),
                        addressee: None,
                    },
                    &["sarah", "player"],
                )
                .unwrap();
        };

        say(&mut store, "sarah", "You came back.");
        input(&mut store, "I said I would.", "keyboard");
        say(&mut store, "sarah", "Most people don't.");
        input(&mut store, "Ask about the job", "choice");
        input(&mut store, "Return to hub", "choice");
        input(&mut store, "Return to hub", "choice");

        let newest = TimelineQuery {
            limit: Some(3),
            kind_prefix: Some("agentic:dialogue:".to_string()),
            reverse: true,
            ..Default::default()
        };

        // Unfiltered, the newest three are nothing but buttons.
        let all: Vec<String> = store
            .timeline(&newest)
            .into_iter()
            .filter_map(|e| e.search_text)
            .collect();
        assert_eq!(all, vec!["Return to hub", "Return to hub", "Ask about the job"]);

        // Spoken only: the newest three lines anyone said (a typed line is
        // player input too, and stays).
        let spoken: Vec<String> = store
            .timeline_spoken(&newest, None)
            .into_iter()
            .filter_map(|e| e.search_text)
            .collect();
        assert_eq!(
            spoken,
            vec!["Most people don't.", "I said I would.", "You came back."]
        );

        // Nothing was removed from the store.
        assert_eq!(store.timeline(&TimelineQuery::default()).len(), 6);
    }
}
