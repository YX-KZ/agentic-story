//! Golden player-data fixtures.
//!
//! Every committed folder `tests-fixtures/player_data/vN/` is byte-frozen.
//! These tests are the mechanical proof that (a) this build still opens
//! every committed version unmodified — an older layout through its
//! migration — (b) the checked-in builder still reproduces the newest
//! version byte for byte, and (c) the YAML/JSON files round-trip with their
//! unknown keys intact. A failure here means a format break: add `vN+1/`,
//! never edit a committed folder.
//!
//! v1 keeps the character's files at the folder root, named after the
//! folder; v2 keeps the same bytes in `memories/` under fixed names.
//! v1–v3 keep the story's files at the story root; v4 keeps the same bytes
//! in the story's own `memories/` folder. That layout changed before any
//! release, so nothing moves the older story files: the tests read them
//! where they are committed, which proves the bytes still open.
//!
//! Regenerate by hand only when creating a NEW version folder:
//!
//!   cargo test --test player_data_golden -- --ignored regenerate_golden_current

use std::path::{Path, PathBuf};

use agentic_story_lib::memory::fixture::{self, CHARACTER_ID, COMMITTED_VERSIONS, STORY_ID};
use agentic_story_lib::memory::frame::FrameStatus;
use agentic_story_lib::memory::search::semantic::EmbeddingCache;
use agentic_story_lib::memory::{FactValue, IndexSource, MemoryStore, ScopeFilter, ScopeMode};
use agentic_story_lib::modules::character_files;

fn golden_root() -> PathBuf {
    fixture::committed_root(fixture::FIXTURE_VERSION)
}

/// Copy committed version `version` into a tempdir so no test can ever
/// modify the frozen bytes (opening with write access may truncate or write
/// `.idx`), then bring the character's files to the current layout the way
/// the app does: an older layout goes through the relocation migration. The
/// story's files stay where that version keeps them.
fn working_copy_of(version: u32) -> tempfile::TempDir {
    let root = fixture::committed_root(version);
    let dir = tempfile::tempdir().unwrap();
    for rel in fixture::fixture_paths_for(version) {
        let src = root.join(&rel);
        let dst = dir.path().join(&rel);
        std::fs::create_dir_all(dst.parent().unwrap()).unwrap();
        std::fs::copy(&src, &dst).unwrap_or_else(|e| panic!("copy {}: {e}", src.display()));
    }
    std::fs::copy(root.join("MANIFEST.json"), dir.path().join("MANIFEST.json")).unwrap();
    let char_dir = dir.path().join("characters").join(CHARACTER_ID);
    character_files::adopt_legacy_memory_files(&char_dir).unwrap();
    dir
}

/// One working copy per committed version, each in the current layout.
fn working_copies() -> Vec<(u32, tempfile::TempDir)> {
    COMMITTED_VERSIONS.iter().map(|&v| (v, working_copy_of(v))).collect()
}

/// The story's play-data folder in a working copy of committed `version`.
fn story_data_dir(root: &Path, version: u32) -> PathBuf {
    root.join(fixture::story_data_dir_for(version))
}

fn story_store_path(root: &Path, version: u32) -> PathBuf {
    story_data_dir(root, version).join("story.mv2")
}

fn character_store_path(root: &Path) -> PathBuf {
    character_files::memory_path(&root.join("characters").join(CHARACTER_ID))
}

#[test]
fn committed_files_match_their_manifest() {
    for &version in COMMITTED_VERSIONS {
        fixture::verify(&fixture::committed_root(version))
            .unwrap_or_else(|e| panic!("v{version}: {e}"));
    }
}

#[test]
fn v1_through_the_migration_is_byte_identical_to_v2() {
    let migrated = working_copy_of(1);
    let v2 = fixture::committed_root(2);
    for rel in fixture::fixture_paths_for(2) {
        assert_eq!(
            std::fs::read(migrated.path().join(&rel)).unwrap(),
            std::fs::read(v2.join(&rel)).unwrap(),
            "{rel}: v1 moved into memories/ differs from v2"
        );
    }
    // Nothing is left behind at the folder root.
    let char_dir = migrated.path().join("characters").join(CHARACTER_ID);
    let root_files: Vec<String> = std::fs::read_dir(&char_dir)
        .unwrap()
        .flatten()
        .filter(|e| e.file_type().unwrap().is_file())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert!(root_files.is_empty(), "left at the root: {root_files:?}");
}

/// v4 is v3 with the story's play data in the story's `memories/` folder:
/// every file has the same bytes, and the newest layout is the one the app
/// itself resolves.
#[test]
fn v4_holds_the_v3_bytes_in_the_story_memories_folder() {
    let (v3, v4) = (fixture::committed_root(3), fixture::committed_root(4));
    let (old, new) = (fixture::fixture_paths_for(3), fixture::fixture_paths_for(4));
    assert_eq!(old.len(), new.len());
    let mut moved = 0;
    for (from, to) in old.iter().zip(&new) {
        assert_eq!(
            std::fs::read(v3.join(from)).unwrap(),
            std::fs::read(v4.join(to)).unwrap(),
            "{to}: v4 differs from v3's {from}"
        );
        if from != to {
            assert_eq!(*to, from.replace("fixture_story/", "fixture_story/memories/"));
            moved += 1;
        }
    }
    assert_eq!(moved, 4, "story.mv2, its two derived files and stats.yaml");

    use agentic_story_lib::modules::story_files;
    let story_dir = v4.join("stories").join(STORY_ID);
    assert_eq!(story_files::story_memory_path(&story_dir), story_store_path(&v4, 4));
    assert_eq!(story_files::story_stats_path(&story_dir), story_data_dir(&v4, 4).join("stats.yaml"));
    // Nothing of the story's sits beside its memories folder.
    let root: Vec<String> = std::fs::read_dir(&story_dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(root, vec!["memories"]);
}

#[test]
fn builder_reproduces_the_committed_bytes() {
    let fresh = tempfile::tempdir().unwrap();
    fixture::build(fresh.path()).unwrap();
    for rel in fixture::fixture_paths() {
        let committed = std::fs::read(golden_root().join(&rel)).unwrap();
        let rebuilt = std::fs::read(fresh.path().join(&rel)).unwrap();
        assert_eq!(committed, rebuilt, "{rel}: builder output drifted from the frozen golden");
    }
    assert_eq!(
        std::fs::read_to_string(golden_root().join("MANIFEST.json")).unwrap(),
        std::fs::read_to_string(fresh.path().join("MANIFEST.json")).unwrap()
    );
}

#[test]
fn goldens_open_read_only_without_warnings() {
    for (version, copy) in working_copies() {
        for path in [story_store_path(copy.path(), version), character_store_path(copy.path())] {
            let mut store = MemoryStore::open_read_only(&path).unwrap();
            let report = store.take_open_report().unwrap();
            assert!(report.is_clean(), "v{version} {}: {report:?}", path.display());
            assert!(matches!(report.index, IndexSource::Snapshot { replayed_records: 0 }));
            assert!(store.frame_count() > 0);
        }
    }
}

#[test]
fn golden_story_store_contents() {
    for (version, copy) in working_copies() {
        check_story_store(copy.path(), version);
    }
}

fn check_story_store(root: &Path, version: u32) {
    let mut store = MemoryStore::open(story_store_path(root, version)).unwrap();
    let kinds: Vec<&str> = store
        .frames()
        .iter()
        .map(|f| f.kind.as_deref().unwrap_or("?"))
        .collect();
    assert_eq!(
        kinds,
        vec![
            "agentic:system:session_start",
            "agentic:dialogue:utterance",
            "agentic:dialogue:input",
            "agentic:dialogue:utterance",
            "agentic:memory:event",
            "agentic:memory:fact",
            "agentic:memory:outcome",
            "agentic:system:session_end",
        ]
    );
    assert_eq!(
        store.get_fact("world", "weather"),
        Some(FactValue::Text("storm".into()))
    );
    // Every frame is stamped with the story id.
    for frame in store.frames() {
        assert_eq!(
            frame.extra_metadata.get("agentic:story_id").map(String::as_str),
            Some(STORY_ID)
        );
    }
    // Dialogue text lives once, in search_text, and rehydrates.
    let line = store.dialogue_payload(1).unwrap();
    assert_eq!(line.text(), "Welcome to the fixture harbor.");
    assert_eq!(store.frames()[1].search_text.as_deref(), Some("Welcome to the fixture harbor."));
}

#[test]
fn golden_character_store_contents() {
    for (_version, copy) in working_copies() {
        check_character_store(copy.path());
    }
}

fn check_character_store(root: &Path) {
    let mut store = MemoryStore::open(character_store_path(root)).unwrap();
    let frames = store.frames().to_vec();
    assert_eq!(frames.len(), 9);

    // Superseded fact chain: frame 2 (wary) superseded by frame 3 (curious).
    assert_eq!(frames[2].status, FrameStatus::Superseded);
    assert_eq!(frames[2].superseded_by, Some(3));
    assert_eq!(frames[3].supersedes, Some(2));
    assert_eq!(
        store.get_fact("self", "mood"),
        Some(FactValue::Text("curious".into()))
    );

    // Zstd frame decodes to the original prose.
    assert_eq!(
        frames[4].canonical_encoding,
        agentic_story_lib::memory::frame::CanonicalEncoding::Zstd
    );
    let prose = store.frame_payload(4).unwrap();
    assert!(String::from_utf8(prose).unwrap().starts_with("The tide tables repeat"));

    // Tombstoned frame.
    assert_eq!(frames[5].status, FrameStatus::Deleted);

    // Cross-story frame keeps its explicit stamp.
    assert_eq!(
        frames[6].extra_metadata.get("agentic:story_id").map(String::as_str),
        Some("other_fixture_story")
    );

    // Horizon marker hides same-story frames older than it, nothing else.
    assert_eq!(frames[7].kind.as_deref(), Some("agentic:memory:horizon"));
    let scope = ScopeFilter::resolve(&store, ScopeMode::Horizon, STORY_ID);
    let hidden: Vec<u64> = frames.iter().filter(|f| scope.hides(f)).map(|f| f.id).collect();
    assert_eq!(hidden, vec![0, 1, 2, 3, 4, 5]);
    assert!(!scope.hides(&frames[6]));
    assert!(!scope.hides(&frames[8]));
}

#[test]
fn snapshot_and_rebuild_agree_on_the_goldens() {
    for (version, copy) in working_copies() {
        for path in [story_store_path(copy.path(), version), character_store_path(copy.path())] {
            let warm = MemoryStore::open(&path).unwrap().frames().to_vec();
            let idx = agentic_story_lib::memory::index_snapshot::snapshot_path(&path);
            std::fs::remove_file(&idx).unwrap();
            let mut cold = MemoryStore::open(&path).unwrap();
            assert!(matches!(cold.take_open_report().unwrap().index, IndexSource::Rebuilt { .. }));
            assert_eq!(cold.frames(), &warm[..], "v{version} {}", path.display());
        }
    }
}

#[test]
fn golden_sidecars_load() {
    for (version, copy) in working_copies() {
        for path in [story_store_path(copy.path(), version), character_store_path(copy.path())] {
            let sidecar = agentic_story_lib::memory::search::semantic::sidecar_path(&path);
            let mut cache = EmbeddingCache::load_from_file(&sidecar).unwrap();
            if version >= 3 {
                // EMB2: the rows load, under the model the header names.
                assert!(cache.len() > 0, "v{version} {}", sidecar.display());
                assert_eq!(cache.dimension(), Some(8));
                assert_eq!(cache.producer(), Some(&fixture::fixture_producer()));
                assert_eq!(cache.adopt_producer(&fixture::fixture_producer()), None);
                assert!(cache.len() > 0);
            } else {
                // EMB1 names no model: it still opens, holds nothing, and is
                // reported as the reason for a rebuild. The file is untouched.
                let before = std::fs::read(&sidecar).unwrap();
                assert_eq!(cache.len(), 0, "v{version} {}", sidecar.display());
                assert!(cache.disk_file_set_aside());
                let reason = cache.adopt_producer(&fixture::fixture_producer());
                assert!(reason.is_some_and(|r| r.contains("older layout")));
                // No model, so no rows: saving keeps the player's file.
                cache.save_to_file(&sidecar).unwrap();
                assert_eq!(std::fs::read(&sidecar).unwrap(), before);
            }
        }
    }
}

#[test]
fn golden_yaml_files_round_trip_with_unknown_keys() {
    for (version, copy) in working_copies() {
        check_yaml_round_trip(copy.path(), version);
    }
}

fn check_yaml_round_trip(root: &Path, version: u32) {
    use agentic_story_lib::modules::character_state::CharacterState;

    let char_dir = root.join("characters").join(CHARACTER_ID);
    let mut state = CharacterState::load(&char_dir, CHARACTER_ID).unwrap();
    assert_eq!(state.relationship.standing, 12);
    assert_eq!(
        state.extra.get("fixture_only_key").and_then(|v| v.as_str()),
        Some("keep me")
    );
    state.interaction_count += 1;
    state.save(&char_dir).unwrap();
    let text = std::fs::read_to_string(CharacterState::sidecar_path(&char_dir)).unwrap();
    assert!(text.contains("fixture_only_key: keep me"), "{text}");

    let stats_path = story_data_dir(root, version).join("stats.yaml");
    let mut stats = agentic_story_lib::story_stats::load(&stats_path).unwrap();
    assert_eq!(stats.times_completed, 1);
    assert_eq!(
        stats.extra.get("fixture_only_key").and_then(|v| v.as_str()),
        Some("keep me")
    );
    stats.times_played += 1;
    agentic_story_lib::story_stats::save(&stats_path, &stats).unwrap();
    let text = std::fs::read_to_string(&stats_path).unwrap();
    assert!(text.contains("fixture_only_key: keep me"), "{text}");
    assert!(text.contains("format: 1"), "{text}");
}

#[test]
fn golden_autosave_meta_extracts() {
    for (_version, copy) in working_copies() {
        let path = copy
            .path()
            .join("userdata")
            .join("saves")
            .join(STORY_ID)
            .join("autosave.json");
        let json: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(json["save_version"], "1");
        assert_eq!(json["current_knot"], "lighthouse");
        assert_eq!(json["primary_character_id"], CHARACTER_ID);
        assert_eq!(json["fixture_only_key"], "keep me");
    }
}

/// Writes a fresh fixture into the committed folder for `FIXTURE_VERSION`.
/// Run by hand ONLY when creating a new version folder (bump
/// `FIXTURE_VERSION` and add it to `COMMITTED_VERSIONS` first); committed
/// folders are frozen and `create_new` refuses to overwrite an existing
/// store, so this fails loudly against a populated folder.
#[test]
#[ignore]
fn regenerate_golden_current() {
    let root = golden_root();
    std::fs::create_dir_all(&root).unwrap();
    let manifest = fixture::build(&root).unwrap();
    println!("wrote {} files under {}", manifest.files.len(), root.display());
}
