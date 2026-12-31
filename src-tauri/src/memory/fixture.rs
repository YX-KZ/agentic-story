//! Golden player-data fixture builder.
//!
//! Generates a small, fully synthetic set of player files — a story store, a
//! character store, their derived `.idx` snapshots and `EMB2` sidecars, a
//! `_state.yml` and `stats.yaml` each carrying one unknown key, and a minimal
//! autosave — with fixed ids, uuids and timestamps, so the output is
//! byte-identical on every run. Each committed copy under
//! `src-tauri/tests-fixtures/player_data/vN/` is byte-frozen; the test in
//! `src-tauri/tests/player_data_golden.rs` proves this build still opens
//! every one unmodified and that this builder still reproduces the newest.
//! A format or layout change adds `vN+1/`; it never edits a committed folder.
//!
//! No real play, no personal data: every string below is invented.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::memory::constants::STORY_ID_KEY;
use crate::memory::dialogue::storage::DialogueFrame;
use crate::memory::engine::lifecycle::MemoryStore;
use crate::memory::frame::builder::FrameBuilder;
use crate::memory::frame::kinds::AgenticFrameKind;
use crate::memory::frame::FrameInsert;
use crate::memory::query::facts::FactValue;
use crate::memory::search::semantic::{hash_text, sidecar_path, EmbeddingCache, Producer};

/// Fixture folder version this builder produces. v2 (2026-11-29): the
/// character's Memories & Experiences live in `memories/` under fixed names
/// (`modules/character_files.rs`); the bytes are v1's, moved. v1 stays
/// committed and frozen, and is opened through the relocation migration.
/// v3 (2026-12-26): the sidecars are `EMB2` (a header naming the model that
/// made the vectors); everything else is v2's bytes. The `EMB1` sidecars of
/// v1 and v2 must keep opening: they load as "made by an unknown model" and
/// are rebuilt from the store.
/// v4 (2026-12-30): the story's play data lives in the story's own
/// `memories/` folder (`modules/story_files.rs`); the bytes are v3's. Nothing
/// moves the story files of v1–v3 (the layout changed before any release):
/// those folders prove that the bytes still open, read where they are.
pub const FIXTURE_VERSION: u32 = 4;
/// Every committed fixture version; each must keep opening.
pub const COMMITTED_VERSIONS: &[u32] = &[1, 2, 3, 4];
/// Story id of the fixture story (folder name = identity key).
pub const STORY_ID: &str = "fixture_story";
/// Character id of the fixture character (folder name = identity key).
pub const CHARACTER_ID: &str = "fixture_character";

const STORY_UUID: [u8; 16] = *b"fixture-story-v1";
const CHARACTER_UUID: [u8; 16] = *b"fixture-charactr";
/// 2026-10-01T00:00:00Z.
const T0: i64 = 1_790_812_800;
const SESSION_ID: &str = "session_1790812800000";
/// Embedding width of the fixture sidecar rows (small on purpose; the
/// reader does not care, the producer-signature check is P6's job).
const EMBED_DIM: usize = 8;

/// One generated file: path relative to the fixture root + blake3 hex.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct FixtureFile {
    pub path: String,
    pub blake3: String,
}

/// `MANIFEST.json` shape.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Manifest {
    pub fixture_version: u32,
    pub format_version: String,
    pub generated_by: String,
    pub files: Vec<FixtureFile>,
}

fn exact(speaker: &str, text: &str, addressee: &str) -> DialogueFrame {
    DialogueFrame::Exact {
        speaker: speaker.to_string(),
        text: text.to_string(),
        beat: Some("fixture beat".to_string()),
        internal: None,
        expression: Some("calm".to_string()),
        addressee: Some(addressee.to_string()),
    }
}

fn input(text: &str) -> DialogueFrame {
    DialogueFrame::PlayerInput {
        text: text.to_string(),
        input_mode: "keyboard".to_string(),
        addressee: Some("Fixture".to_string()),
    }
}

fn marker(kind: AgenticFrameKind, ts: i64) -> FrameInsert {
    let mut insert = FrameBuilder::new(kind)
        .payload(SESSION_ID.as_bytes())
        .tag("session", SESSION_ID)
        .system_only()
        .build();
    insert.timestamp = Some(ts);
    insert
}

fn stamped(mut insert: FrameInsert, ts: i64) -> FrameInsert {
    insert.timestamp = Some(ts);
    insert
}

/// Deterministic unit vector for a frame id.
fn vector(frame_id: u64) -> Vec<f32> {
    let mut v: Vec<f32> = (0..EMBED_DIM)
        .map(|i| ((frame_id * 7 + i as u64 * 3) % 11) as f32 - 5.0)
        .collect();
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
    for x in &mut v {
        *x /= norm;
    }
    v
}

/// The invented model the fixture sidecars name in their header.
#[must_use]
pub fn fixture_producer() -> Producer {
    Producer::new(0xF1C7_0000_0000_0003, "fixture-embedder", EMBED_DIM)
}

fn write_sidecar(store: &MemoryStore, path: &Path) -> Result<(), String> {
    let mut cache = EmbeddingCache::new();
    cache.adopt_producer(&fixture_producer());
    for frame in store.frames() {
        if let Some(text) = frame.search_text.as_deref().filter(|t| !t.is_empty()) {
            cache.insert(frame.id, hash_text(text), vector(frame.id));
        }
    }
    cache.save_to_file(path)
}

fn build_story_store(path: &Path) -> Result<(), String> {
    let mut store = MemoryStore::create_with_identity(path, STORY_UUID, T0).map_err(|e| e.to_string())?;
    store.set_ambient_story_id(STORY_ID);
    let witnesses = [CHARACTER_ID, "player"];
    let mut ts = T0;
    let mut step = || {
        ts += 30;
        ts
    };
    let e = |r: crate::memory::error::Result<u64>| r.map_err(|e| e.to_string());

    e(store.put_frame(marker(AgenticFrameKind::SessionStart, step())))?;
    let mut d = exact("Fixture", "Welcome to the fixture harbor.", "player");
    e(store.put_dialogue_at(&mut d, &witnesses, step()))?;
    let mut d = input("Tell me about the lighthouse.");
    e(store.put_dialogue_at(&mut d, &witnesses, step()))?;
    let mut d = exact("Fixture", "The lighthouse keeper left in a storm.", "player");
    e(store.put_dialogue_at(&mut d, &witnesses, step()))?;
    e(store.put_frame(stamped(
        FrameBuilder::new(AgenticFrameKind::MemoryEvent)
            .payload(b"The player found the keeper's logbook.")
            .search_text("The player found the keeper's logbook.")
            .tag("session", SESSION_ID)
            .extra(STORY_ID_KEY, STORY_ID)
            .witnessed_by(&witnesses)
            .build(),
        step(),
    )))?;
    e(store.set_fact_at("world", "weather", FactValue::Text("storm".into()), step()))?;
    e(store.put_frame(stamped(
        FrameBuilder::new(AgenticFrameKind::SessionOutcome)
            .payload(br#"{"completed":true,"last_knot":"lighthouse"}"#)
            .search_text("The player completed this adventure, reaching \"lighthouse\".")
            .tag("session", SESSION_ID)
            .extra(STORY_ID_KEY, STORY_ID)
            .witnessed_by(&witnesses)
            .build(),
        step(),
    )))?;
    e(store.put_frame(marker(AgenticFrameKind::SessionEnd, step())))?;
    store.write_index_snapshot().map_err(|e| e.to_string())?;
    write_sidecar(&store, &sidecar_path(path))
}

fn build_character_store(path: &Path) -> Result<(), String> {
    let mut store =
        MemoryStore::create_with_identity(path, CHARACTER_UUID, T0).map_err(|e| e.to_string())?;
    store.set_ambient_story_id(STORY_ID);
    let witnesses = [CHARACTER_ID, "player"];
    let mut ts = T0;
    let mut step = || {
        ts += 30;
        ts
    };
    let e = |r: crate::memory::error::Result<u64>| r.map_err(|e| e.to_string());

    // Dialogue witnessed in the fixture story.
    let mut d = exact("Fixture", "Welcome to the fixture harbor.", "player");
    e(store.put_dialogue_at(&mut d, &witnesses, step()))?;
    let mut d = input("Tell me about the lighthouse.");
    e(store.put_dialogue_at(&mut d, &witnesses, step()))?;
    // A fact, then a superseding write of the same slot.
    e(store.set_fact_at("self", "mood", FactValue::Text("wary".into()), step()))?;
    e(store.set_fact_at("self", "mood", FactValue::Text("curious".into()), step()))?;
    // A zstd-compressed frame (the reader supports Zstd even though the
    // app's writers never compress).
    let prose = "The tide tables repeat every fortnight. ".repeat(12);
    e(store.put_frame(stamped(
        FrameBuilder::new(AgenticFrameKind::Belief)
            .payload(prose.as_bytes())
            .search_text("tide tables")
            .compress()
            .public()
            .build(),
        step(),
    )))?;
    // A frame that is later tombstoned.
    let doomed = e(store.put_frame(stamped(
        FrameBuilder::new(AgenticFrameKind::Narration)
            .payload(b"A gull lands on the rail.")
            .search_text("A gull lands on the rail.")
            .public()
            .build(),
        step(),
    )))?;
    store.mark_deleted(doomed).map_err(|e| e.to_string())?;
    // A frame from another story (cross-story provenance): an explicit
    // stamp wins over the ambient one.
    let other = exact("Fixture", "Different harbor, same gulls.", "player");
    let mut insert = FrameBuilder::new(AgenticFrameKind::Utterance)
        .payload_json(&other.without_text())
        .map_err(|e| e.to_string())?
        .search_text(other.text())
        .tag("speaker", "Fixture")
        .extra("agentic:beat", "fixture beat")
        .extra(STORY_ID_KEY, "other_fixture_story")
        .witnessed_by(&witnesses)
        .build();
    insert.timestamp = Some(step());
    e(store.put_frame(insert))?;
    // Horizon marker for the fixture story.
    e(store.put_frame(stamped(
        FrameBuilder::new(AgenticFrameKind::HorizonMarker)
            .payload(SESSION_ID.as_bytes())
            .tag("session", SESSION_ID)
            .extra(STORY_ID_KEY, STORY_ID)
            .system_only()
            .build(),
        step(),
    )))?;
    // One line after the horizon.
    let mut d = exact("Fixture", "New tide, new story.", "player");
    e(store.put_dialogue_at(&mut d, &witnesses, step()))?;
    store.write_index_snapshot().map_err(|e| e.to_string())?;
    write_sidecar(&store, &sidecar_path(path))
}

impl MemoryStore {
    /// `put_dialogue` with a fixed timestamp (fixture determinism).
    fn put_dialogue_at(
        &mut self,
        dialogue: &mut DialogueFrame,
        witnesses: &[&str],
        ts: i64,
    ) -> crate::memory::error::Result<u64> {
        let stored = dialogue.without_text();
        let (kind, speaker, beat, addressee) = match dialogue {
            DialogueFrame::Exact {
                speaker,
                beat,
                addressee,
                ..
            } => (
                AgenticFrameKind::Utterance,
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
                Some(speaker.clone()),
                Some(beat.clone()),
                addressee.clone(),
            ),
            DialogueFrame::PlayerInput { addressee, .. } => {
                (AgenticFrameKind::PlayerInput, None, None, addressee.clone())
            }
        };
        let mut builder = FrameBuilder::new(kind)
            .payload_json(&stored)?
            .search_text(dialogue.text());
        if let Some(speaker) = speaker {
            builder = builder.tag("speaker", &speaker);
        }
        if let Some(beat) = beat {
            builder = builder.extra("agentic:beat", &beat);
        }
        if let Some(addressee) = addressee {
            builder = builder.extra("agentic:addressee", &addressee);
        }
        builder = if witnesses.is_empty() {
            builder.public()
        } else {
            builder.witnessed_by(witnesses)
        };
        let mut insert = builder.build();
        insert.timestamp = Some(ts);
        self.put_frame(insert)
    }

    /// `set_fact` with a fixed timestamp (fixture determinism).
    fn set_fact_at(
        &mut self,
        entity: &str,
        slot: &str,
        value: FactValue,
        ts: i64,
    ) -> crate::memory::error::Result<u64> {
        let existing = self
            .frames()
            .iter()
            .rev()
            .filter(|f| f.status == crate::memory::frame::FrameStatus::Active)
            .filter(|f| f.kind.as_deref() == Some(AgenticFrameKind::Fact.to_kind_string()))
            .find(|f| {
                f.extra_metadata.get("agentic:fact:entity").map(String::as_str) == Some(entity)
                    && f.extra_metadata.get("agentic:fact:slot").map(String::as_str) == Some(slot)
            })
            .map(|f| f.id);
        let value_json = serde_json::to_string(&value).unwrap_or_else(|_| "null".to_string());
        let mut builder = FrameBuilder::new(AgenticFrameKind::Fact)
            .payload_json(&value)?
            .extra("agentic:fact:entity", entity)
            .extra("agentic:fact:slot", slot)
            .extra("agentic:fact:value", &value_json)
            .search_text(&format!("{entity} {slot}"));
        if let Some(old) = existing {
            builder = builder.supersedes(old);
        }
        let mut insert = builder.build();
        insert.timestamp = Some(ts);
        self.put_frame(insert)
    }
}

const STATE_YML: &str = "\
# Synthetic fixture — no real play. `fixture_only_key` is an unknown key
# that every build must preserve on round trip.
version: 1
character_id: fixture_character
relationship:
  standing: 12
  willing: 3
interaction_count: 4
memories: []
facts:
  favorite_place: lighthouse
fixture_only_key: keep me
";

const STATS_YAML: &str = "\
# Synthetic fixture — no real play. `fixture_only_key` is an unknown key.
format: 1
times_played: 2
times_died: 0
times_completed: 1
counters:
  lanterns_lit: 3.0
texts:
  last_word: harbor
achievements:
- found_logbook
fixture_only_key: keep me
";

const AUTOSAVE_JSON: &str = r#"{
  "save_version": "1",
  "saved_at": "2026-10-01T00:05:00Z",
  "story_id": "fixture_story",
  "current_knot": "lighthouse",
  "primary_character_id": "fixture_character",
  "cast": { "guide": "fixture_character" },
  "ink_state": "{\"inkSaveVersion\":10,\"root\":[]}",
  "timer_scope": "story",
  "fixture_only_key": "keep me"
}
"#;

fn write_text(path: &Path, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

/// Relative paths of every file the builder produces, in manifest order.
#[must_use]
pub fn fixture_paths() -> Vec<String> {
    fixture_paths_for(FIXTURE_VERSION)
}

/// Relative paths of every file in committed fixture `version`, in manifest
/// order. v1 kept the character's files at the folder root, named after it;
/// v1–v3 kept the story's files at the story root.
#[must_use]
pub fn fixture_paths_for(version: u32) -> Vec<String> {
    let story = story_data_dir_for(version);
    let character_files = if version >= 2 {
        vec![
            format!("characters/{CHARACTER_ID}/memories/memory.mv2"),
            format!("characters/{CHARACTER_ID}/memories/memory.mv2.embeddings.bin"),
            format!("characters/{CHARACTER_ID}/memories/memory.mv2.idx"),
            format!("characters/{CHARACTER_ID}/memories/state.yml"),
        ]
    } else {
        vec![
            format!("characters/{CHARACTER_ID}/{CHARACTER_ID}.mv2"),
            format!("characters/{CHARACTER_ID}/{CHARACTER_ID}.mv2.embeddings.bin"),
            format!("characters/{CHARACTER_ID}/{CHARACTER_ID}.mv2.idx"),
            format!("characters/{CHARACTER_ID}/{CHARACTER_ID}_state.yml"),
        ]
    };
    let mut paths = character_files;
    paths.extend([
        format!("{story}/stats.yaml"),
        format!("{story}/story.mv2"),
        format!("{story}/story.mv2.embeddings.bin"),
        format!("{story}/story.mv2.idx"),
        format!("userdata/saves/{STORY_ID}/autosave.json"),
    ]);
    paths
}

/// The folder that holds the story's play data in committed fixture
/// `version`, relative to the fixture root: the story's `memories/` folder
/// since v4, the story root before.
#[must_use]
pub fn story_data_dir_for(version: u32) -> String {
    if version >= 4 {
        format!("stories/{STORY_ID}/memories")
    } else {
        format!("stories/{STORY_ID}")
    }
}

/// Build the whole fixture under `root` (which must not already hold the
/// stores — `create_new` refuses to overwrite). Returns the manifest.
pub fn build(root: &Path) -> Result<Manifest, String> {
    use crate::modules::character_files::{memories_dir, memory_path, state_path};
    use crate::modules::story_files::{story_memories_dir, story_memory_path, story_stats_path};
    let story_dir = root.join("stories").join(STORY_ID);
    let char_dir = root.join("characters").join(CHARACTER_ID);
    std::fs::create_dir_all(story_memories_dir(&story_dir)).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(memories_dir(&char_dir)).map_err(|e| e.to_string())?;

    build_story_store(&story_memory_path(&story_dir))?;
    build_character_store(&memory_path(&char_dir))?;
    write_text(&state_path(&char_dir), STATE_YML)?;
    write_text(&story_stats_path(&story_dir), STATS_YAML)?;
    write_text(
        &root.join("userdata").join("saves").join(STORY_ID).join("autosave.json"),
        AUTOSAVE_JSON,
    )?;

    let manifest = manifest_of(root)?;
    let json = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    write_text(&root.join("MANIFEST.json"), &format!("{json}\n"))?;
    Ok(manifest)
}

/// Hash every fixture file under `root` into a manifest (does not read or
/// write `MANIFEST.json` itself).
pub fn manifest_of(root: &Path) -> Result<Manifest, String> {
    manifest_of_version(root, FIXTURE_VERSION)
}

/// [`manifest_of`] for committed fixture `version`'s file layout.
pub fn manifest_of_version(root: &Path, version: u32) -> Result<Manifest, String> {
    let mut files = Vec::new();
    for rel in fixture_paths_for(version) {
        let bytes = std::fs::read(root.join(&rel)).map_err(|e| format!("{rel}: {e}"))?;
        files.push(FixtureFile {
            path: rel,
            blake3: blake3::hash(&bytes).to_hex().to_string(),
        });
    }
    Ok(Manifest {
        fixture_version: version,
        format_version: format!(
            "{}.{}",
            crate::memory::constants::SPEC_MAJOR,
            crate::memory::constants::SPEC_MINOR
        ),
        generated_by: "src-tauri/src/memory/fixture.rs".to_string(),
        files,
    })
}

/// Read `root/MANIFEST.json`.
pub fn read_manifest(root: &Path) -> Result<Manifest, String> {
    let bytes = std::fs::read(root.join("MANIFEST.json")).map_err(|e| e.to_string())?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

/// Every file named in the committed manifest, with its on-disk hash
/// recomputed; a mismatch names the file.
pub fn verify(root: &Path) -> Result<(), String> {
    let committed = read_manifest(root)?;
    let actual = manifest_of_version(root, committed.fixture_version)?;
    let mut mismatches: BTreeMap<String, (String, String)> = BTreeMap::new();
    for (c, a) in committed.files.iter().zip(actual.files.iter()) {
        if c.path != a.path || c.blake3 != a.blake3 {
            mismatches.insert(c.path.clone(), (c.blake3.clone(), a.blake3.clone()));
        }
    }
    if committed.files.len() != actual.files.len() {
        return Err(format!(
            "manifest lists {} files, builder knows {}",
            committed.files.len(),
            actual.files.len()
        ));
    }
    if mismatches.is_empty() {
        Ok(())
    } else {
        Err(format!("fixture files differ from MANIFEST.json: {mismatches:?}"))
    }
}

/// Where the committed `vN/` folder lives relative to the crate.
#[must_use]
pub fn committed_root(version: u32) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests-fixtures")
        .join("player_data")
        .join(format!("v{version}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The builder is deterministic: two runs, byte-identical output.
    #[test]
    fn build_is_deterministic() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let ma = build(a.path()).unwrap();
        let mb = build(b.path()).unwrap();
        assert_eq!(ma, mb);
        for rel in fixture_paths() {
            assert_eq!(
                std::fs::read(a.path().join(&rel)).unwrap(),
                std::fs::read(b.path().join(&rel)).unwrap(),
                "{rel} differs between runs"
            );
        }
        verify(a.path()).unwrap();
    }
}
