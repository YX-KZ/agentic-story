//! Tauri commands for memory system operations.
//!
//! Exposes the MV2 memory system to the frontend via Tauri invoke.
//! All MemoryStore file I/O is wrapped in `spawn_blocking` since it is synchronous.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::commands::character_library_commands::mv2_is_busy;
use crate::commands::llm_commands::LlmState;
use crate::llm::structured::apply_structured_output;
use crate::memory::frame::{Frame, FrameStatus};
use crate::memory::recall::format::{format_memory_for_prompt, RetrievedMemory};
use crate::memory::recall::sharpness::compute_memory_clarity;
use crate::memory::search::semantic::{hash_text, recall_mask, EmbeddingCache, Producer, RecallMask};
use crate::memory::text_embed::TextEmbedder;
use crate::memory::constants::STORY_ID_KEY;
use crate::memory::{
    build_scope_filter, is_choice_input_mode, is_salient_kind, player_line_label,
    AgenticFrameKind, DialogueFrame, FactValue, MemoryStore, SalientWrite, ScopeFilter, ScopeMode, SessionManager, TimelineEntry,
    TimelineQuery, SALIENT_KINDS,
};
use crate::transparency::{Category, Severity, TransparencyEmitter, TransparencyLogEntry};

/// Managed state holding active memory sessions.
#[derive(Default)]
pub struct MemoryState {
    pub sessions: tokio::sync::Mutex<HashMap<String, SessionManager>>,
    pub embedding_caches: tokio::sync::Mutex<HashMap<String, EmbeddingCache>>,
    /// Set once the idle flush task (`start_idle_flusher`) is running.
    pub idle_flusher_started: std::sync::atomic::AtomicBool,
    /// Number of the newest `index_memory_backlog` run; an older run stops
    /// when it sees a newer number.
    pub backlog_run: std::sync::atomic::AtomicU64,
}

/// Managed state for the ONNX text embedding model (BGE-small-en-v1.5).
/// Wraps TextEmbedder in a Mutex because it lazy-loads the ONNX session
/// on first use (requires &mut self).
pub struct TextEmbedState {
    pub embedder: tokio::sync::Mutex<TextEmbedder>,
    /// Session-lifetime cache of ad-hoc text embeddings keyed by content hash
    /// (used by `embed_rank` — image captions repeat across `# shot:` picks).
    pub adhoc_cache: tokio::sync::Mutex<HashMap<u64, Vec<f32>>>,
}

impl TextEmbedState {
    pub fn new(embedder: TextEmbedder) -> Self {
        Self {
            embedder: tokio::sync::Mutex::new(embedder),
            adhoc_cache: tokio::sync::Mutex::new(HashMap::new()),
        }
    }
}

/// Derive embedding cache file path from the .mv2 store path.
/// E.g., `/path/to/sarah.mv2` → `/path/to/sarah.mv2.embeddings.bin`
fn embedding_cache_path(store_path: &Path) -> PathBuf {
    crate::memory::search::semantic::sidecar_path(store_path)
}

/// Get or load an embedding cache for a store.
/// Uses the store's file path as key (persists across sessions).
/// On first access, tries to load from disk; creates empty cache if no file exists.
/// Loaded whole (~1.6 KB resident per entry) and kept for the life of the
/// process — nothing evicts it on session close (only Clear Story Memory and
/// character reset/delete remove entries).
fn get_or_load_cache<'a>(
    caches: &'a mut HashMap<String, EmbeddingCache>,
    store_path: &Path,
) -> &'a mut EmbeddingCache {
    let key = store_path.to_string_lossy().to_string();
    caches.entry(key).or_insert_with(|| {
        let disk_path = embedding_cache_path(store_path);
        EmbeddingCache::load_from_file(&disk_path).unwrap_or_else(|e| {
            eprintln!("[Memory] Failed to load embedding cache from {}: {}", disk_path.display(), e);
            EmbeddingCache::new()
        })
    })
}

/// Save embedding cache to disk alongside the .mv2 file. Appends only the
/// rows added since the last save (O(new rows)); a no-op when nothing
/// changed, so recall calls that embedded nothing write nothing.
fn save_cache(cache: &mut EmbeddingCache, store_path: &Path) {
    if cache.is_empty() || !cache.is_dirty() {
        return;
    }
    let disk_path = embedding_cache_path(store_path);
    if let Err(e) = cache.save_to_file(&disk_path) {
        eprintln!("[Memory] Failed to save embedding cache to {}: {}", disk_path.display(), e);
    }
}

/// Tie a store's index to the model that is loaded now (loading it if
/// needed). Rows made by anything else are dropped and embedded again from
/// the store's text; the returned reason says why, when that happened. Fails
/// with `MODEL_MISSING:text_embedding:` while the model isn't installed, and
/// then touches nothing.
fn adopt_embedder(cache: &mut EmbeddingCache, embedder: &mut TextEmbedder) -> Result<Option<String>, String> {
    let signature = embedder.loaded_signature()?;
    let producer = Producer::new(signature, &embedder.spec().id, embedder.dimension());
    Ok(cache.adopt_producer(&producer))
}

/// How many memories one background-indexing step embeds before it lets
/// go of the locks, so a recall waiting on them is served between steps.
const BACKLOG_CHUNK: usize = 16;

/// What [`index_memory_backlog`] did.
#[derive(Debug, Clone, Default, Serialize)]
pub struct BacklogReport {
    /// Memories that got a vector in this run.
    pub indexed: usize,
    /// Stores whose index was rebuilt, each with the reason.
    pub rebuilt: Vec<String>,
    /// The run stopped early (session closed, or another run asked it to).
    pub cancelled: bool,
}

/// Embed up to [`BACKLOG_CHUNK`] memories of `store` that have no vector yet.
/// Returns how many were embedded, how many are still owed, and why the
/// index was rebuilt (if it was). The memories themselves are only read.
fn index_backlog_step(
    store: &MemoryStore,
    embedder: &mut TextEmbedder,
    cache: &mut EmbeddingCache,
) -> Result<(usize, usize, Option<String>), String> {
    let rebuilt = adopt_embedder(cache, embedder)?;
    let mask = recall_mask(store, None, cache, None, None, None);
    let batch = &mask.uncached[..mask.uncached.len().min(BACKLOG_CHUNK)];
    if batch.is_empty() {
        return Ok((0, 0, rebuilt));
    }
    let texts: Vec<&str> = batch.iter().map(|(_, _, t)| t.as_str()).collect();
    let embeddings = embedder.embed_documents(&texts)?;
    for ((fid, hash, _), emb) in batch.iter().zip(embeddings) {
        cache.insert(*fid, *hash, emb);
    }
    save_cache(cache, store.path());
    Ok((batch.len(), mask.uncached.len() - batch.len(), rebuilt))
}

/// Index, in the background, every memory in this session's stores that has
/// no vector: written while the memory model was missing, or left behind by
/// an index made with another model. Without this the first recall would do
/// all of it inside one reply.
///
/// Works in small steps and releases the locks between them. Stops when the
/// session closes or a newer run starts. Only the derived
/// `.mv2.embeddings.bin` files are written.
#[tauri::command]
pub async fn index_memory_backlog(
    session_id: String,
    state: State<'_, MemoryState>,
    embed_state: State<'_, TextEmbedState>,
    app: AppHandle,
) -> Result<BacklogReport, String> {
    use std::sync::atomic::Ordering;

    let run = state.backlog_run.fetch_add(1, Ordering::SeqCst) + 1;
    let started = std::time::Instant::now();
    let mut report = BacklogReport::default();

    let targets: Vec<String> = {
        let sessions = state.sessions.lock().await;
        let mgr = sessions
            .get(&session_id)
            .ok_or_else(|| format!("Session not found: {session_id}"))?;
        std::iter::once("story".to_string())
            .chain(mgr.character_stores.keys().cloned())
            .collect()
    };

    'stores: for target in targets {
        loop {
            if state.backlog_run.load(Ordering::SeqCst) != run {
                report.cancelled = true;
                break 'stores;
            }
            // Same lock order as recall: embedder, sessions, caches.
            let step = {
                let mut embedder = embed_state.embedder.lock().await;
                let sessions = state.sessions.lock().await;
                let Some(mgr) = sessions.get(&session_id) else {
                    report.cancelled = true;
                    break 'stores;
                };
                let store: &MemoryStore = if target == "story" {
                    &mgr.story_store
                } else {
                    match mgr.character_stores.get(&target) {
                        Some(store) => store,
                        None => break,
                    }
                };
                let store_path = store.path().to_path_buf();
                let mut caches = state.embedding_caches.lock().await;
                let cache = get_or_load_cache(&mut caches, &store_path);
                index_backlog_step(store, &mut embedder, cache)
                    .map(|(done, left, rebuilt)| (done, left, rebuilt, store_path))
            };
            let (done, left, rebuilt, store_path) = step?;
            report.indexed += done;
            if let Some(reason) = rebuilt {
                let _ = app.emit_transparency_log(
                    TransparencyLogEntry::new(
                        Category::DiskWrite,
                        Severity::Info,
                        "index_memory_backlog",
                        format!(
                            "Rebuilding the memory search index for the {target} store: {reason}. The memories themselves are not changed"
                        ),
                    )
                    .with_details(serde_json::json!({
                        "store": store_path.display().to_string(),
                        "file": embedding_cache_path(&store_path).display().to_string(),
                        "derived": true,
                        "reason": reason,
                    })),
                );
                report.rebuilt.push(format!("{target}: {reason}"));
            }
            if left == 0 {
                break;
            }
            tokio::task::yield_now().await;
        }
    }

    if report.indexed > 0 || report.cancelled {
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(
                Category::DiskWrite,
                Severity::Safe,
                "index_memory_backlog",
                format!(
                    "[Memory] Indexed {} earlier memories in the background ({} ms{})",
                    report.indexed,
                    started.elapsed().as_millis(),
                    if report.cancelled { ", stopped early" } else { "" }
                ),
            )
            .with_details(serde_json::json!({
                "indexed": report.indexed,
                "rebuilt": report.rebuilt,
                "cancelled": report.cancelled,
                "derived": true,
            })),
        );
    }
    Ok(report)
}

/// One recall call's eligibility mask: filters frames (status, scope,
/// visibility, time window), embeds any eligible frame the cache lacks, and
/// persists the new rows. The cache itself is the search index — nothing is
/// rebuilt per call.
fn prepare_recall(
    store: &MemoryStore,
    character: Option<&str>,
    embedder: &mut TextEmbedder,
    cache: &mut EmbeddingCache,
    before_timestamp: Option<i64>,
    after_timestamp: Option<i64>,
    scope: Option<&ScopeFilter>,
) -> Result<RecallMask, String> {
    // Vectors from another model are useless: drop them before the mask
    // decides what still needs embedding.
    if let Some(reason) = adopt_embedder(cache, embedder)? {
        log::info!(
            "Rebuilding the memory index beside {}: {reason}",
            store.path().display()
        );
    }

    let mask = recall_mask(store, character, cache, before_timestamp, after_timestamp, scope);
    if !mask.uncached.is_empty() {
        let texts: Vec<&str> = mask.uncached.iter().map(|(_, _, t)| t.as_str()).collect();
        let embeddings = embedder.embed_documents(&texts)?;
        if embeddings.len() != mask.uncached.len() {
            return Err(format!(
                "Batch embedding returned {} results for {} inputs",
                embeddings.len(),
                mask.uncached.len()
            ));
        }
        for ((fid, hash, _), emb) in mask.uncached.iter().zip(embeddings) {
            cache.insert(*fid, *hash, emb);
        }
        save_cache(cache, store.path());
    }
    Ok(mask)
}

// --- Serde types for the frontend ---

/// Dialogue input from the frontend (tagged enum).
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type")]
pub enum DialogueInput {
    Exact {
        speaker: String,
        text: String,
        #[serde(default)]
        beat: Option<String>,
        #[serde(default)]
        internal: Option<String>,
        #[serde(default)]
        expression: Option<String>,
        #[serde(default)]
        addressee: Option<String>,
    },
    Generated {
        speaker: String,
        beat: String,
        #[serde(rename = "contextHash")]
        context_hash: u64,
        #[serde(default)]
        addressee: Option<String>,
    },
    PlayerInput {
        text: String,
        #[serde(rename = "inputMode")]
        input_mode: String,
        #[serde(default)]
        addressee: Option<String>,
    },
}

impl From<DialogueInput> for DialogueFrame {
    fn from(input: DialogueInput) -> Self {
        match input {
            DialogueInput::Exact {
                speaker,
                text,
                beat,
                internal,
                expression,
                addressee,
            } => DialogueFrame::Exact {
                speaker,
                text,
                beat,
                internal,
                expression,
                addressee,
            },
            DialogueInput::Generated {
                speaker,
                beat,
                context_hash,
                addressee,
            } => DialogueFrame::Generated {
                speaker,
                beat,
                context_hash,
                addressee,
            },
            DialogueInput::PlayerInput {
                text,
                input_mode,
                addressee,
            } => DialogueFrame::PlayerInput {
                text,
                input_mode,
                addressee,
            },
        }
    }
}

/// Relationship info returned to the frontend.
#[derive(Debug, Clone, Serialize)]
pub struct RelationshipInfo {
    pub trust: i64,
    pub respect: i64,
    pub affection: i64,
    pub fear: i64,
}

/// Timeline entry returned to the frontend.
#[derive(Debug, Clone, Serialize)]
pub struct TimelineInfo {
    pub frame_id: u64,
    pub timestamp: i64,
    pub kind: Option<String>,
    pub search_text: Option<String>,
    /// Who spoke this frame. `None` for player input and narration. The
    /// frontend needs it to render a timeline entry honestly — a character
    /// store holds other characters' lines.
    pub speaker: Option<String>,
    /// The frame's `agentic:story_id` stamp — provenance for the render-time
    /// "another adventure" label on cross-story memories. `None` on frames
    /// written before stamping (2026-06-12).
    pub story_id: Option<String>,
}

impl From<TimelineEntry> for TimelineInfo {
    fn from(entry: TimelineEntry) -> Self {
        Self {
            frame_id: entry.frame_id,
            timestamp: entry.timestamp,
            kind: entry.kind,
            search_text: entry.search_text,
            speaker: entry.speaker,
            story_id: entry.story_id,
        }
    }
}

/// Who is reading, for witness visibility. A character searching its OWN
/// store reads as [`OWN_STORE_VIEWER`]: everything in its store is its
/// memory, whatever id the frames were stamped with (a renamed folder keeps
/// its memories). The story store keeps the per-id witness check — it holds
/// every frame, and that check is what keeps an absent character from
/// knowing what was said without them.
///
/// [`OWN_STORE_VIEWER`]: crate::memory::frame::OWN_STORE_VIEWER
fn recall_viewer<'a>(store_target: &str, character: Option<&'a str>) -> Option<&'a str> {
    match character {
        Some(c) if store_target != "story" && c == store_target => {
            Some(crate::memory::frame::OWN_STORE_VIEWER)
        }
        other => other,
    }
}

// --- Helper to get a store ref from session + target ---

/// Resolve which MemoryStore to use: `"story"` → story store, otherwise character store.
fn get_store_mut<'a>(
    session: &'a mut SessionManager,
    store_target: &str,
) -> Result<&'a mut MemoryStore, String> {
    if store_target == "story" {
        Ok(session.story_store())
    } else {
        session
            .character_store(store_target)
            .ok_or_else(|| format!("Character store not found: {store_target}"))
    }
}

// --- Commands ---

/// Open a memory session for a story and its characters.
///
/// `story_id` is stamped ambiently as `agentic:story_id` on every frame
/// written through this session (story store and character stores alike).
#[tauri::command]
pub async fn open_memory_session(
    story_dir: String,
    story_id: String,
    character_dirs: Vec<(String, String)>,
    state: State<'_, MemoryState>,
    app: AppHandle,
) -> Result<String, String> {
    let story_path = PathBuf::from(&story_dir);
    let story_id_for_open = story_id.clone();
    let char_dirs: Vec<(String, PathBuf)> = character_dirs
        .into_iter()
        .map(|(id, dir)| (id, PathBuf::from(dir)))
        .collect();

    let (session_id, mut mgr) = tokio::task::spawn_blocking(move || {
        // Build the borrow-friendly slice
        let char_refs: Vec<(&str, &std::path::Path)> = char_dirs
            .iter()
            .map(|(id, p)| (id.as_str(), p.as_path()))
            .collect();

        let mut mgr = SessionManager::open(&story_path, &story_id_for_open, &char_refs)
            .map_err(|e| e.to_string())?;
        let session_id = mgr.begin_session().map_err(|e| e.to_string())?;
        Ok::<_, String>((session_id, mgr))
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    // What opening each store found: a rebuilt index is informational, a
    // dropped tail or skipped record is a warning — both also go to app.log.
    for report in mgr.take_open_reports() {
        emit_open_report(&app, &report);
    }

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Safe,
            "open_memory_session",
            format!("Opened memory session: {session_id}"),
        )
        .with_details(serde_json::json!({
            "session_id": session_id,
            "story_dir": story_dir,
            "story_id": story_id,
        })),
    );

    state.sessions.lock().await.insert(session_id.clone(), mgr);
    start_idle_flusher(&state, &app);
    Ok(session_id)
}

/// Surface a store's open report (every skip or truncation is a
/// Transparency warning with byte offsets, written to `app.log` too).
fn emit_open_report(app: &AppHandle, report: &crate::memory::OpenReport) {
    use crate::memory::IndexSource;

    if report.is_clean() && matches!(report.index, IndexSource::Snapshot { .. }) {
        return;
    }
    let details = serde_json::to_value(report).unwrap_or_default();
    if report.has_warnings() {
        let message = format!(
            "[Memory] Recovered {}: {} byte(s) of torn tail dropped, {} unreadable record(s) skipped, {} frame id(s) lost",
            report.path, report.truncated_bytes, report.gaps.len(), report.lost_frame_ids.len()
        );
        log::warn!("{message} — {details}");
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(
                Category::Memory,
                Severity::Warning,
                "open_memory_session",
                message,
            )
            .with_details(details),
        );
        return;
    }
    let message = match &report.index {
        IndexSource::Rebuilt { reason, records } if reason != "new store" => format!(
            "[Memory] Rebuilt the frame index of {} from its log ({} record(s), {} ms): {reason}",
            report.path, records, report.open_ms
        ),
        _ if report.newer_minor => format!(
            "[Memory] {} was written by a newer minor format version; {} unknown record(s) skipped",
            report.path, report.unknown_records
        ),
        _ if report.unknown_records > 0 => format!(
            "[Memory] {} holds {} record(s) of a type this build does not know (skipped)",
            report.path, report.unknown_records
        ),
        _ => return,
    };
    log::info!("{message}");
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(Category::Memory, Severity::Info, "open_memory_session", message)
            .with_details(details),
    );
}

/// Idle flush point: once per process, a background task that
/// flushes every open session every `IDLE_FLUSH_SECS`. A no-op while every
/// put already fsyncs; it exists so the per-line cadence can be relaxed on a
/// slow-fsync platform without losing the safety net.
fn start_idle_flusher(state: &MemoryState, app: &AppHandle) {
    const IDLE_FLUSH_SECS: u64 = 60;
    if state
        .idle_flusher_started
        .swap(true, std::sync::atomic::Ordering::SeqCst)
    {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(IDLE_FLUSH_SECS)).await;
            let state = app.state::<MemoryState>();
            let mut sessions = state.sessions.lock().await;
            for (id, mgr) in sessions.iter_mut() {
                match mgr.flush_all() {
                    Ok(0) => {}
                    Ok(n) => {
                        let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                            Category::DiskWrite,
                            Severity::Safe,
                            "memory_idle_flush",
                            format!("[Memory] Idle flush synced {n} store(s) of session {id}"),
                        ));
                    }
                    Err(e) => log::warn!("[Memory] Idle flush of session {id} failed: {e}"),
                }
            }
        }
    });
}

/// Flush point for the frontend: called on every knot change so
/// any append not yet synced reaches disk. A no-op while every put already
/// fsyncs (`FSYNC_PER_PUT`); never writes the index snapshot. Unknown
/// session ids are ignored (the session may already be closed).
#[tauri::command]
pub async fn flush_memory_session(
    session_id: String,
    state: State<'_, MemoryState>,
    app: AppHandle,
) -> Result<usize, String> {
    let mut sessions = state.sessions.lock().await;
    let Some(mgr) = sessions.get_mut(&session_id) else {
        return Ok(0);
    };
    let synced = mgr.flush_all().map_err(|e| e.to_string())?;
    if synced > 0 {
        let _ = app.emit_transparency_log(TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Safe,
            "flush_memory_session",
            format!("[Memory] Flushed {synced} store(s) at knot change"),
        ));
    }
    Ok(synced)
}

/// Close a memory session (writes the SessionEnd frame, flushes every store
/// and refreshes their index snapshots).
#[tauri::command]
pub async fn close_memory_session(
    session_id: String,
    state: State<'_, MemoryState>,
    app: AppHandle,
) -> Result<(), String> {
    let mut sessions = state.sessions.lock().await;
    let Some(mut mgr) = sessions.remove(&session_id) else {
        // Already closed (e.g., by window close handler) — not an error
        return Ok(());
    };

    tokio::task::spawn_blocking(move || mgr.end_session().map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("Task join error: {e}"))??;

    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::DiskWrite,
        Severity::Safe,
        "close_memory_session",
        format!("Closed memory session: {session_id}"),
    ));

    Ok(())
}

/// Write a Memory Horizon signpost (playthrough boundary) to the story store
/// and every character store in the session (`# memory_horizon: true` tag).
///
/// Append-only — nothing is deleted. The marker carries the session's story
/// id; horizon-respecting recall scope modes skip same-story frames older
/// than the latest marker, while other stories' frames stay fully visible.
/// Returns the number of stores marked.
#[tauri::command]
pub async fn set_memory_horizon(
    session_id: String,
    state: State<'_, MemoryState>,
    app: AppHandle,
) -> Result<usize, String> {
    let mut sessions = state.sessions.lock().await;
    let mgr = sessions
        .get_mut(&session_id)
        .ok_or_else(|| format!("Unknown memory session: {session_id}"))?;

    let story_id = mgr.story_id().to_string();
    let written = mgr.write_memory_horizon().map_err(|e| e.to_string())?;
    drop(sessions);

    let stores: Vec<serde_json::Value> = written
        .iter()
        .map(|(label, frame_id)| serde_json::json!({ "store": label, "frame_id": frame_id }))
        .collect();
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Info,
            "set_memory_horizon",
            format!(
                "Memory horizon signpost written for story '{story_id}' across {} store(s)",
                written.len()
            ),
        )
        .with_details(serde_json::json!({
            "session_id": session_id,
            "story_id": story_id,
            "stores": stores,
        })),
    );

    Ok(written.len())
}

/// Delete a memory store and its derived files (embedding sidecar, index
/// snapshot). Missing files are not an error — the goal is "ensure gone".
/// Returns how many files were removed.
fn remove_store_files(store_path: &Path) -> usize {
    let mut removed = 0;
    for path in [
        store_path.to_path_buf(),
        embedding_cache_path(store_path),
        crate::memory::index_snapshot::snapshot_path(store_path),
    ] {
        if path.exists() && std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// A story that holds a record of the player's conversations.
#[derive(Debug, Clone, Serialize)]
pub struct StoryMemoryEntry {
    /// Story folder name.
    pub story_id: String,
    pub title: String,
    /// Story folder path, as `clear_story_memory` takes it.
    pub story_dir: String,
}

/// Whether a story log holds anything beyond session markers. Opening a
/// session writes a marker by itself, so a log that was just cleared and
/// reopened counts as empty.
fn has_story_records(frames: &[Frame]) -> bool {
    let markers = [
        AgenticFrameKind::SessionStart.to_kind_string(),
        AgenticFrameKind::SessionEnd.to_kind_string(),
    ];
    frames
        .iter()
        .any(|f| !f.kind.as_deref().is_some_and(|kind| markers.contains(&kind)))
}

/// Whether the closed log at `store_path` has something to clear. Read-only.
/// A log that is busy or can't be read is listed: hiding it would tell the
/// player there is nothing there.
fn closed_store_has_records(store_path: &Path) -> bool {
    if !matches!(mv2_is_busy(store_path), Ok(false)) {
        return true;
    }
    MemoryStore::open_read_only(store_path).map_or(true, |store| has_story_records(store.frames()))
}

/// The title a story declares, or its folder name when it can't be loaded.
fn story_title(story_dir: &Path, story_id: &str) -> String {
    crate::modules::load_story(story_dir)
        .ok()
        .and_then(|story| story.metadata.title)
        .unwrap_or_else(|| story_id.to_string())
}

/// Every story folder under `stories_dir` whose log has records, by title.
/// `open` answers for logs a live session holds.
fn stories_with_records(stories_dir: &Path, open: &HashMap<PathBuf, bool>) -> Vec<StoryMemoryEntry> {
    let Ok(entries) = std::fs::read_dir(stories_dir) else {
        return Vec::new(); // no stories folder yet
    };
    let mut found: Vec<StoryMemoryEntry> = entries
        .flatten()
        .filter_map(|entry| {
            let story_dir = entry.path();
            let story_id = entry.file_name().to_string_lossy().to_string();
            let store_path = crate::modules::story_files::story_memory_path(&story_dir);
            if story_id.starts_with('.') || !store_path.is_file() {
                return None;
            }
            let has_records = open
                .get(&store_path)
                .copied()
                .unwrap_or_else(|| closed_store_has_records(&store_path));
            has_records.then(|| StoryMemoryEntry {
                title: story_title(&story_dir, &story_id),
                story_dir: story_dir.display().to_string(),
                story_id,
            })
        })
        .collect();
    found.sort_by_key(|entry| entry.title.to_lowercase());
    found
}

/// List the stories that hold a record of the player's conversations, for
/// Settings → Data → Clear Story Memory. Changes nothing on disk.
#[tauri::command]
pub async fn list_story_memories(
    state: State<'_, MemoryState>,
    app: AppHandle,
) -> Result<Vec<StoryMemoryEntry>, String> {
    let open: HashMap<PathBuf, bool> = {
        let mut sessions = state.sessions.lock().await;
        sessions
            .values_mut()
            .map(|mgr| {
                let store = mgr.story_store();
                (store.path().to_path_buf(), has_story_records(store.frames()))
            })
            .collect()
    };
    let stories_dir = crate::fs::get_paths().stories.clone();
    let found = tokio::task::spawn_blocking(move || stories_with_records(&stories_dir, &open))
        .await
        .map_err(|e| format!("Task join error: {e}"))?;

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskRead,
            Severity::Safe,
            "list_story_memories",
            format!("Found {} story log(s) with recorded conversations", found.len()),
        )
        .with_details(serde_json::json!({
            "stories": found.iter().map(|entry| &entry.story_id).collect::<Vec<_>>(),
        })),
    );
    Ok(found)
}

/// Clear a story's own session log: deletes `stories/{id}/memories/story.mv2`
/// (plus its `.embeddings.bin` sidecar and `.idx` snapshot). The file is
/// recreated empty the next time a session opens.
///
/// **Character memory is never touched here** (2026-09-29).
/// A character's `memories/memory.mv2` holds what
/// they remember across every story they have been in; a library character
/// swapped into this story would lose unrelated memories. Erasing a
/// character's memory is a separate, per-character act behind a typed
/// confirmation (`reset_character_data`).
///
/// `memories/stats.yaml` (STORY_STAT counters, achievements) beside it is
/// untouched, and so is every cast member's own `memories/` folder. Callers
/// MUST close any open session over the story store first (the frontend does
/// this before invoking); a store still in use is refused.
#[tauri::command]
pub async fn clear_story_memory(
    story_dir: String,
    state: State<'_, MemoryState>,
    app: AppHandle,
) -> Result<usize, String> {
    let story_path = crate::modules::story_files::story_memory_path(Path::new(&story_dir));
    if mv2_is_busy(&story_path)? {
        return Err("This story's memory is in use. Leave the story, then try again.".to_string());
    }

    // Drop the cached embeddings keyed by the story store so stale vectors
    // don't survive the wipe.
    {
        let mut caches = state.embedding_caches.lock().await;
        caches.remove(&story_path.to_string_lossy().to_string());
    }

    let path_for_delete = story_path.clone();
    let removed = tokio::task::spawn_blocking(move || remove_store_files(&path_for_delete))
        .await
        .map_err(|e| format!("Task join error: {e}"))?;
    if story_path.exists() {
        return Err(format!("Could not delete {}", story_path.display()));
    }

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Info,
            "clear_story_memory",
            format!("Cleared story session log: removed {removed} file(s); character memories kept"),
        )
        .with_details(serde_json::json!({
            "story_dir": story_dir,
            "stores": [story_path.display().to_string()],
            "character_memory": "kept",
            "disk_operation": if removed > 0 { "delete" } else { "read" },
        })),
    );

    Ok(removed)
}

/// Extract the search_text from a DialogueFrame (the text that gets embedded).
fn dialogue_search_text(frame: &DialogueFrame) -> &str {
    match frame {
        DialogueFrame::Exact { text, .. } => text.as_str(),
        DialogueFrame::Generated { beat, .. } => beat.as_str(),
        DialogueFrame::PlayerInput { text, .. } => text.as_str(),
    }
}

/// Write-time embedding: embed `search_text` once and cache the vector for
/// every `(store_path, frame_id)` that was just written, so the frame is
/// recall-ready without a lazy indexing pass. Failure is non-fatal — the
/// text is stored and indexing happens lazily at recall time.
///
/// Callers MUST have released the sessions lock first: this acquires the
/// embedder, and recall_moments acquires embedder→sessions — holding
/// sessions→embedder here would be an ABBA deadlock.
async fn embed_written_frames(
    search_text: &str,
    written: &[(PathBuf, u64)],
    state: &MemoryState,
    embed_state: &TextEmbedState,
    app: &AppHandle,
    source: &'static str,
) {
    if search_text.trim().is_empty() || written.is_empty() {
        return;
    }

    let embed_start = std::time::Instant::now();
    let mut embedder = embed_state.embedder.lock().await;
    match embedder.embed_document(search_text) {
        Ok(embedding) => {
            let embed_ms = embed_start.elapsed().as_millis();
            let dim = embedding.len();
            let content_hash = hash_text(search_text);

            let mut caches = state.embedding_caches.lock().await;
            for (store_path, fid) in written {
                let cache = get_or_load_cache(&mut caches, store_path);
                // The model is loaded (the embed above succeeded), so this
                // only ties the index to it; older rows of another model go.
                if adopt_embedder(cache, &mut embedder).is_err() {
                    continue;
                }
                cache.insert(*fid, content_hash, embedding.clone());
                save_cache(cache, store_path);
            }
            drop(caches);

            let frame_ids: Vec<u64> = written.iter().map(|(_, fid)| *fid).collect();
            let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                Category::DiskWrite,
                Severity::Safe,
                source,
                format!(
                    "[Memory] Embedded {} frame(s) {frame_ids:?} ({dim}-dim, {embed_ms}ms)",
                    written.len()
                ),
            ));
        }
        Err(e) => {
            let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                Category::DiskWrite,
                Severity::Safe,
                source,
                format!(
                    "[Memory] Write-time embedding failed: {}",
                    &e[..e.len().min(100)]
                ),
            ));
        }
    }
}

/// Convert SessionManager salient-write records into the `(path, frame_id)`
/// pairs the embedding helper consumes.
fn salient_write_paths(written: &[SalientWrite]) -> Vec<(PathBuf, u64)> {
    written
        .iter()
        .map(|w| (w.store_path.clone(), w.frame_id))
        .collect()
}

/// Where a dialogue frame's character-store copies went.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
struct WitnessRouting {
    /// Witnesses whose store took the frame.
    written: Vec<String>,
    /// Witnesses with no open store in this session — nothing was written
    /// for them (the story log still has the line).
    no_store: Vec<String>,
    /// Witnesses whose store refused the write, with the error.
    failed: Vec<(String, String)>,
}

/// The Transparency Pane row for one `store_dialogue` call. Always names
/// every store the line reached; a witness that was skipped (no open store)
/// or whose write failed turns the row into a warning and is named in the
/// message — a line that silently misses a character's memory is the bug
/// this row exists to make visible.
fn store_dialogue_log(
    frame_id: u64,
    witnesses: &[String],
    routing: &WitnessRouting,
) -> TransparencyLogEntry {
    let mut message = format!(
        "Stored dialogue frame (id={frame_id}, +{} character stores)",
        routing.written.len()
    );
    if !routing.no_store.is_empty() {
        message.push_str(&format!(
            " — no open memory store for: {}",
            routing.no_store.join(", ")
        ));
    }
    if !routing.failed.is_empty() {
        let names: Vec<&str> = routing.failed.iter().map(|(w, _)| w.as_str()).collect();
        message.push_str(&format!(" — WRITE FAILED for: {}", names.join(", ")));
    }
    let clean = routing.no_store.is_empty() && routing.failed.is_empty();
    let mut stores = vec!["story".to_string()];
    stores.extend(routing.written.iter().cloned());
    TransparencyLogEntry::new(
        Category::DiskWrite,
        if clean { Severity::Safe } else { Severity::Warning },
        "store_dialogue",
        message,
    )
    .with_details(serde_json::json!({
        "frame_id": frame_id,
        "witnesses": witnesses,
        "stores": stores,
        "no_store": routing.no_store,
        "failed": routing
            .failed
            .iter()
            .map(|(w, e)| serde_json::json!({ "witness": w, "error": e }))
            .collect::<Vec<_>>(),
    }))
}

/// Store a dialogue frame in the story store and in each witnessing character's store.
/// This dual-write ensures characters remember conversations across different stories.
/// After writing, embeds the frame's search_text via ONNX for immediate recall readiness.
#[tauri::command]
pub async fn store_dialogue(
    session_id: String,
    dialogue: DialogueInput,
    witnesses: Vec<String>,
    state: State<'_, MemoryState>,
    embed_state: State<'_, TextEmbedState>,
    app: AppHandle,
) -> Result<u64, String> {
    let mut sessions = state.sessions.lock().await;
    let mgr = sessions
        .get_mut(&session_id)
        .ok_or_else(|| format!("Session not found: {session_id}"))?;

    let frame: DialogueFrame = dialogue.into();
    let witness_refs: Vec<&str> = witnesses.iter().map(String::as_str).collect();

    // 1. Write to story store (ground truth for this story). One record +
    //    one fsync; the returned id is the frame's dense id, durable now.
    let story_store = mgr.story_store();
    let frame_id = story_store
        .put_dialogue(frame.clone(), &witness_refs)
        .map_err(|e| e.to_string())?;

    // Collect store paths for embedding (story + character stores that succeed)
    let story_store_path = story_store.path().to_path_buf();
    let mut written_store_paths: Vec<(PathBuf, u64)> = vec![(story_store_path, frame_id)];

    // 2. Write to each witnessing character's store (cross-story memory)
    // Skip "player" and "narrator" — they don't have character stores
    let mut routing = WitnessRouting::default();
    for witness in &witnesses {
        if witness == "player" || witness == "narrator" {
            continue;
        }
        match mgr.character_store(witness) {
            Some(char_store) => match char_store.put_dialogue(frame.clone(), &witness_refs) {
                Ok(char_frame_id) => {
                    // The embedding cache is keyed by this frame id.
                    written_store_paths.push((char_store.path().to_path_buf(), char_frame_id));
                    routing.written.push(witness.clone());
                }
                Err(e) => {
                    // Don't fail — the story store write already succeeded —
                    // but never lose the line silently either.
                    eprintln!("[Memory] Failed to write to character store '{witness}': {e}");
                    routing.failed.push((witness.clone(), e.to_string()));
                }
            },
            // A witness with no open store: the line reached the story log
            // only. Reported, because a routing miss used to be invisible.
            None => routing.no_store.push(witness.clone()),
        }
    }

    let _ = app.emit_transparency_log(store_dialogue_log(frame_id, &witnesses, &routing));

    // Release sessions lock BEFORE embedding (embed_written_frames acquires
    // the embedder; see its ABBA-deadlock note).
    let search_text_owned = dialogue_search_text(&frame).to_string();
    drop(sessions);

    // 3. Write-time embedding so the frame is recall-ready immediately.
    embed_written_frames(
        &search_text_owned,
        &written_store_paths,
        &state,
        &embed_state,
        &app,
        "store_dialogue",
    )
    .await;

    Ok(frame_id)
}

/// Set a fact in a memory store.
#[tauri::command]
pub async fn set_memory_fact(
    session_id: String,
    store_target: String,
    entity: String,
    slot: String,
    value: String,
    state: State<'_, MemoryState>,
    app: AppHandle,
) -> Result<u64, String> {
    let mut sessions = state.sessions.lock().await;
    let mgr = sessions
        .get_mut(&session_id)
        .ok_or_else(|| format!("Session not found: {session_id}"))?;

    let store = get_store_mut(mgr, &store_target)?;
    let frame_id = store
        .set_fact(&entity, &slot, FactValue::Text(value.clone()))
        .map_err(|e| e.to_string())?;

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Safe,
            "set_memory_fact",
            format!("Set fact {entity}.{slot}"),
        )
        .with_details(serde_json::json!({
            "entity": entity, "slot": slot, "value": value, "store": store_target
        })),
    );

    Ok(frame_id)
}

/// Get a fact from a memory store. `scope_mode` applies the recall scope
/// filter (provenance × horizon) — absent or "open" reads everything.
#[tauri::command]
pub async fn get_memory_fact(
    session_id: String,
    store_target: String,
    entity: String,
    slot: String,
    scope_mode: Option<String>,
    state: State<'_, MemoryState>,
) -> Result<Option<String>, String> {
    let sessions = state.sessions.lock().await;
    let mgr = sessions
        .get(&session_id)
        .ok_or_else(|| format!("Session not found: {session_id}"))?;
    let story_id = mgr.story_id().to_string();

    // get_fact takes &self, so we need immutable access.
    let store = if store_target == "story" {
        &mgr.story_store
    } else {
        mgr.character_stores
            .get(&store_target)
            .ok_or_else(|| format!("Character store not found: {store_target}"))?
    };

    let scope = build_scope_filter(store, &story_id, scope_mode.as_deref());
    Ok(store
        .get_fact_scoped(&entity, &slot, scope.as_ref())
        .map(|v| match v {
            FactValue::Text(s) => s,
            FactValue::Number(n) => n.to_string(),
            FactValue::Bool(b) => b.to_string(),
            FactValue::Null => "null".to_string(),
        }))
}

/// Get all facts for an entity from a memory store. `scope_mode` applies the
/// recall scope filter (provenance × horizon).
#[tauri::command]
pub async fn get_memory_facts_for_entity(
    session_id: String,
    store_target: String,
    entity: String,
    scope_mode: Option<String>,
    state: State<'_, MemoryState>,
) -> Result<HashMap<String, String>, String> {
    let sessions = state.sessions.lock().await;
    let mgr = sessions
        .get(&session_id)
        .ok_or_else(|| format!("Session not found: {session_id}"))?;
    let story_id = mgr.story_id().to_string();

    let store = if store_target == "story" {
        &mgr.story_store
    } else {
        mgr.character_stores
            .get(&store_target)
            .ok_or_else(|| format!("Character store not found: {store_target}"))?
    };

    let scope = build_scope_filter(store, &story_id, scope_mode.as_deref());
    let facts = store.facts_for_scoped(&entity, scope.as_ref());
    Ok(facts
        .into_iter()
        .map(|(k, v)| {
            let s = match v {
                FactValue::Text(s) => s,
                FactValue::Number(n) => n.to_string(),
                FactValue::Bool(b) => b.to_string(),
                FactValue::Null => "null".to_string(),
            };
            (k, s)
        })
        .collect())
}

/// Get a relationship view from a memory store.
#[tauri::command]
pub async fn get_memory_relationship(
    session_id: String,
    store_target: String,
    from: String,
    to: String,
    state: State<'_, MemoryState>,
) -> Result<RelationshipInfo, String> {
    let sessions = state.sessions.lock().await;
    let mgr = sessions
        .get(&session_id)
        .ok_or_else(|| format!("Session not found: {session_id}"))?;

    let store = if store_target == "story" {
        &mgr.story_store
    } else {
        mgr.character_stores
            .get(&store_target)
            .ok_or_else(|| format!("Character store not found: {store_target}"))?
    };

    let rel = store.relationship(&from, &to);
    Ok(RelationshipInfo {
        trust: rel.trust,
        respect: rel.respect,
        affection: rel.affection,
        fear: rel.fear,
    })
}

/// Get a timeline of frames from a memory store. `scope_mode` applies the
/// recall scope filter server-side (TimelineInfo carries no extra_metadata,
/// so the compound provenance×horizon rule cannot be applied by callers).
///
/// `spoken_only: true` leaves out the player's button clicks (frames with
/// `input_mode: "choice"`) BEFORE the limit is applied — for callers that
/// quote entries back as speech (see `MemoryStore::timeline_spoken`).
#[tauri::command]
pub async fn get_memory_timeline(
    session_id: String,
    store_target: String,
    limit: Option<usize>,
    kind_prefix: Option<String>,
    reverse: Option<bool>,
    scope_mode: Option<String>,
    spoken_only: Option<bool>,
    state: State<'_, MemoryState>,
) -> Result<Vec<TimelineInfo>, String> {
    if ScopeMode::parse(scope_mode.as_deref()).blocks_all() {
        return Ok(Vec::new());
    }

    let mut sessions = state.sessions.lock().await;
    let mgr = sessions
        .get_mut(&session_id)
        .ok_or_else(|| format!("Session not found: {session_id}"))?;
    let story_id = mgr.story_id().to_string();
    let store = get_store_mut(mgr, &store_target)?;

    let query = TimelineQuery {
        limit,
        kind_prefix,
        reverse: reverse.unwrap_or(false),
        ..Default::default()
    };

    let scope = build_scope_filter(store, &story_id, scope_mode.as_deref());
    let entries = if spoken_only.unwrap_or(false) {
        store.timeline_spoken(&query, scope.as_ref())
    } else {
        store.timeline_scoped(&query, scope.as_ref())
    };
    Ok(entries.into_iter().map(TimelineInfo::from).collect())
}

/// A formatted recall result returned to the frontend.
#[derive(Debug, Clone, Serialize)]
pub struct FormattedRecall {
    pub frame_id: u64,
    pub clarity: String,
    pub formatted: String,
    pub relevance: f32,
}

/// Retrieve semantically relevant memories for a character, formatted with recall clarity.
///
/// 1. Gets the memory store from the session
/// 2. Builds a SemanticIndex using ONNX embeddings (filtered by character visibility)
/// 3. Searches for the query
/// 4. Formats each result with MemoryClarity
/// 5. Returns sorted by relevance
#[tauri::command]
pub async fn get_character_recall(
    session_id: String,
    store_target: String,
    character: Option<String>,
    query: String,
    sharpness: f32,
    top_k: Option<usize>,
    scope_mode: Option<String>,
    state: State<'_, MemoryState>,
    embed_state: State<'_, TextEmbedState>,
) -> Result<Vec<FormattedRecall>, String> {
    let top_k = top_k.unwrap_or(5);

    if ScopeMode::parse(scope_mode.as_deref()).blocks_all() {
        return Ok(Vec::new());
    }

    // Get ONNX embedder
    let mut embedder = embed_state.embedder.lock().await;

    // Get the store (mutable: a player line's input mode lives in its payload)
    let mut sessions = state.sessions.lock().await;
    let mgr = sessions
        .get_mut(&session_id)
        .ok_or_else(|| format!("Session not found: {session_id}"))?;
    let story_id = mgr.story_id().to_string();
    let store = get_store_mut(mgr, &store_target)?;

    // Witness visibility: a character reading its own store sees all of it.
    let character_ref = recall_viewer(&store_target, character.as_deref());

    // Recall scope (provenance × horizon) — hidden frames are never indexed.
    let scope = build_scope_filter(store, &story_id, scope_mode.as_deref());

    // The per-store embedding cache is the index; build this call's mask.
    let store_path = store.path().to_path_buf();
    let mut caches = state.embedding_caches.lock().await;
    let cache = get_or_load_cache(&mut caches, &store_path);
    let mask = prepare_recall(store, character_ref, &mut embedder, cache, None, None, scope.as_ref())?;

    if mask.eligible_count == 0 {
        return Ok(Vec::new());
    }

    // Search
    let query_embedding = embedder.embed_query(&query)?;
    let results = cache.search_masked(&query_embedding, top_k, &mask.eligible);
    drop(caches);

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    // Format results
    let mut formatted = Vec::new();
    for (frame_id, relevance) in results {
        let frame = match store.frame_by_id(frame_id) {
            Ok(f) => f.clone(),
            Err(_) => continue,
        };

        if frame.status != FrameStatus::Active {
            continue;
        }

        // Hits come from the scope-filtered index, but keep the format loop
        // honest too (defense in depth — mirrors the recall_moments windows).
        if scope.as_ref().map_or(false, |s| s.hides(&frame)) {
            continue;
        }

        let text = match &frame.search_text {
            Some(t) if !t.is_empty() => t.clone(),
            _ => continue,
        };

        let age_seconds = (now - frame.timestamp).max(0);
        let clarity = compute_memory_clarity(sharpness, age_seconds);

        // Determine speaker from frame kind + tags
        // PlayerInput frames have no speaker (→ None → "Player" in formatter)
        // Utterance frames have a "speaker:name" tag
        let speaker = if frame.kind.as_deref() == Some("agentic:dialogue:input") {
            None // player input
        } else {
            frame.speaker_tag().map(String::from)
        };

        let memory = RetrievedMemory {
            content: text,
            timestamp: frame.timestamp,
            topic: None,
            speaker,
            // A clicked button reads back as `Player chose: "…"`.
            input_mode: store.player_input_mode(frame_id),
        };

        let clarity_str = match clarity {
            crate::memory::recall::sharpness::MemoryClarity::Crystal => "crystal",
            crate::memory::recall::sharpness::MemoryClarity::Clear => "clear",
            crate::memory::recall::sharpness::MemoryClarity::Fuzzy => "fuzzy",
            crate::memory::recall::sharpness::MemoryClarity::Vague => "vague",
            crate::memory::recall::sharpness::MemoryClarity::Gone => continue,
        };

        if let Some(formatted_text) = format_memory_for_prompt(&memory, clarity, sharpness) {
            formatted.push(FormattedRecall {
                frame_id,
                clarity: clarity_str.to_string(),
                formatted: formatted_text,
                relevance,
            });
        }
    }

    Ok(formatted)
}

// --- Moment Recall ---

/// A single frame within a recalled moment.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MomentFrame {
    /// Speaker name, or None for player input. Salient frames carry a
    /// bracketed label ("[Memory event]").
    pub speaker: Option<String>,
    /// The dialogue/input text
    pub text: String,
    /// Beat (emotional direction) if stored
    pub beat: Option<String>,
    /// Optional private thought (if stored in source dialogue)
    pub internal: Option<String>,
    /// Optional emotional expression (if stored in source dialogue)
    pub expression: Option<String>,
    /// Frame timestamp (unix seconds)
    pub timestamp: i64,
    /// Frame kind: "utterance", "input", "narration", "event", "outcome",
    /// or "summary"
    pub kind: String,
    /// Who this line was directed at (display name, or "player"). `None` on
    /// frames written before multi-party addressing. Lets the compaction
    /// labeller say "Player (to Sergeant Briggs)" instead of implying the
    /// player was talking to the recalling character.
    #[serde(default)]
    pub addressee: Option<String>,
    /// The frame's `agentic:story_id` stamp. Character stores are
    /// cross-story; the compaction renderer compares this against the
    /// current story to label a moment "another adventure" — derived at
    /// render time so the same frame relabels itself as the player moves
    /// between stories. `None` on pre-stamping frames (2026-06-12).
    #[serde(default)]
    pub story_id: Option<String>,
    /// How a player line (`kind: "input"`) was entered: `"keyboard"`,
    /// `"wheel"`, `"voice"` or `"choice"`. `None` on every other kind and on
    /// synthetic moments. A `"choice"` is a story button the player clicked:
    /// every renderer shows it as an action (`Player chose: …`), never as
    /// something they said. Read from the frame payload at recall time —
    /// nothing on disk changed, so existing stores read back the same way.
    #[serde(default)]
    pub input_mode: Option<String>,
}

/// A raw conversation moment: a cluster of surrounding frames around a semantic hit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RawMoment {
    /// The dialogue frames in this moment, in chronological order
    pub frames: Vec<MomentFrame>,
    /// Best relevance score among the hit frames in this moment
    pub relevance: f32,
    /// Timestamp of the best-match frame (for time-ago formatting)
    pub center_timestamp: i64,
}

/// Same-story gate for session outcomes, shared by `get_salient_frames`
/// (salient channel) and `build_moments_from_ranges` (semantic + expansion
/// channels). "You left partway through" is resumption context — meaningless
/// in another story, and observed actively misleading: a cross-story outcome
/// quoting a titled story fed a character false evidence about who the
/// player was. Strict on missing stamps: salient writes are always stamped
/// (`write_salient_frame`), so an unstamped outcome is pre-stamping legacy
/// and gates out too. Non-outcome kinds always pass.
fn outcome_belongs_to_story(
    kind: Option<&str>,
    frame_story_id: Option<&str>,
    current_story_id: &str,
) -> bool {
    kind != Some("agentic:memory:outcome") || frame_story_id == Some(current_story_id)
}

/// May this frame anchor a moment in the reunion (first-seen) recall?
///
/// "Self" means the character lived it first-hand:
/// 1. an utterance they spoke;
/// 2. player input addressed to them — or with no addressee at all, which is
///    every frame written before multi-party addressing plus every
///    single-party scene, where the player was talking to whoever was there;
/// 3. any salient frame (event / outcome / summary), which is a deliberately
///    recorded memory of their own.
///
/// Everything else is a line they merely overheard. It can still ride along
/// inside a moment's expansion window — it just cannot be the reason a
/// memory surfaces when a character is remembering *the player*.
fn frame_is_self_anchor(frame: &Frame, self_name: &str) -> bool {
    let kind = frame.kind.as_deref().unwrap_or("");
    if is_salient_kind(kind) {
        return true;
    }
    let self_name = self_name.trim();
    if kind == "agentic:dialogue:input" {
        return match frame.addressee().map(str::trim) {
            None => true,
            Some(a) if a.is_empty() => true,
            Some(a) => a.eq_ignore_ascii_case(self_name),
        };
    }
    frame
        .speaker_tag()
        .is_some_and(|s| s.trim().eq_ignore_ascii_case(self_name))
}

/// Expand hit frame-ids to `±radius` ranges and merge overlapping/adjacent
/// ranges, keeping the best score per merged range. Returned unsorted.
fn merge_hit_ranges(
    hit_scores: &HashMap<u64, f32>,
    radius: u64,
    frame_count: u64,
) -> Vec<(u64, u64, f32)> {
    let mut ranges: Vec<(u64, u64, f32)> = Vec::new(); // (start, end_inclusive, best_score)
    for (&frame_id, &score) in hit_scores {
        let start = frame_id.saturating_sub(radius);
        let end = (frame_id + radius).min(frame_count.saturating_sub(1));
        ranges.push((start, end, score));
    }

    // Sort by start position for merging
    ranges.sort_by_key(|r| r.0);

    let mut merged: Vec<(u64, u64, f32)> = Vec::new();
    for (start, end, score) in ranges {
        if let Some(last) = merged.last_mut() {
            if start <= last.1 + 1 {
                // Overlapping or adjacent — merge
                last.1 = last.1.max(end);
                if score > last.2 {
                    last.2 = score;
                }
                continue;
            }
        }
        merged.push((start, end, score));
    }
    merged
}

/// Build RawMoments from merged frame-id ranges, honoring the scope filter,
/// character witness visibility, and `before_timestamp`.
///
/// Admits dialogue frames AND salient frames (memory events, session
/// outcomes, playthrough summaries). Salient frames get bracketed speaker
/// labels ("[Memory event]", "[Outcome]", "[Past summary]") so downstream
/// formatting never attributes their third-person prose to the player.
fn build_moments_from_ranges(
    store: &mut MemoryStore,
    merged: &[(u64, u64, f32)],
    hit_scores: &HashMap<u64, f32>,
    character_ref: Option<&str>,
    scope: Option<&ScopeFilter>,
    before_timestamp: Option<i64>,
    after_timestamp: Option<i64>,
    current_story_id: &str,
) -> Vec<RawMoment> {
    let mut moments = Vec::new();
    for (start, end, best_score) in merged {
        let mut frames = Vec::new();
        let mut center_ts = 0i64;

        // Find the center frame (the one with best score in this range)
        let mut best_hit_id = *start;
        let mut best_hit_score = 0.0f32;
        for id in *start..=*end {
            if let Some(&s) = hit_scores.get(&id) {
                if s > best_hit_score {
                    best_hit_score = s;
                    best_hit_id = id;
                }
            }
        }

        for id in *start..=*end {
            let frame = match store.frame_by_id(id) {
                Ok(f) => f.clone(),
                Err(_) => continue,
            };

            if let Some(ts_limit) = before_timestamp {
                if frame.timestamp >= ts_limit {
                    continue;
                }
            }

            // Window expansion must honor the recency floor too, or
            // out-of-window neighbors re-enter around in-window hits.
            if let Some(ts_floor) = after_timestamp {
                if frame.timestamp < ts_floor {
                    continue;
                }
            }

            // Window expansion must honor the scope filter too, or hidden
            // neighbors re-enter through windows around visible hits.
            if scope.map_or(false, |s| s.hides(&frame)) {
                continue;
            }

            if frame.status != FrameStatus::Active {
                continue;
            }

            // Dialogue and salient frames only — facts, horizon markers, and
            // system frames never enter moments.
            let kind_str = frame.kind.as_deref().unwrap_or("");
            let is_dialogue = kind_str.starts_with("agentic:dialogue:");
            if !is_dialogue && !is_salient_kind(kind_str) {
                continue;
            }

            let frame_story_id = frame.extra_metadata.get(STORY_ID_KEY).cloned();

            // Session outcomes are same-story ONLY (mirrors the
            // get_salient_frames gate; this covers the semantic + salient
            // expansion paths) — see `outcome_belongs_to_story`.
            if !outcome_belongs_to_story(
                Some(kind_str),
                frame_story_id.as_deref(),
                current_story_id,
            ) {
                continue;
            }

            // Check character visibility
            if let Some(ch) = character_ref {
                if !frame.visible_to(ch) {
                    continue;
                }
            }

            // Determine speaker. Salient frames are third-person prose — a
            // bracketed label keeps the compaction formatter from printing
            // them as "Player: ...".
            let speaker = match kind_str {
                "agentic:dialogue:input" => None, // player
                "agentic:memory:event" => Some("[Memory event]".to_string()),
                "agentic:memory:outcome" => Some("[Outcome]".to_string()),
                "agentic:memory:summary" => Some("[Past summary]".to_string()),
                _ => frame.speaker_tag().map(String::from),
            };
            let addressee = frame.addressee().map(String::from);

            // Get beat from extra_metadata
            let mut beat = frame.extra_metadata.get("agentic:beat").cloned();
            let mut internal: Option<String> = None;
            let mut expression: Option<String> = None;
            let mut text = match &frame.search_text {
                Some(t) if !t.is_empty() => t.clone(),
                _ => continue,
            };

            let mut input_mode: Option<String> = None;
            if is_dialogue {
                match store.dialogue_payload(id) {
                    Ok(DialogueFrame::Exact {
                        text: payload_text,
                        beat: payload_beat,
                        internal: payload_internal,
                        expression: payload_expression,
                        ..
                    }) => {
                        if !payload_text.is_empty() {
                            text = payload_text;
                        }
                        if payload_beat.is_some() {
                            beat = payload_beat;
                        }
                        internal = payload_internal;
                        expression = payload_expression;
                    }
                    // How the player entered the line: a clicked button
                    // ("choice") is rendered as an action, not as speech.
                    Ok(DialogueFrame::PlayerInput {
                        input_mode: payload_mode,
                        ..
                    }) => input_mode = Some(payload_mode),
                    _ => {}
                }
            }

            // Determine kind label
            let kind_label = match kind_str {
                "agentic:dialogue:input" => "input",
                "agentic:dialogue:utterance" => "utterance",
                "agentic:memory:event" => "event",
                "agentic:memory:outcome" => "outcome",
                "agentic:memory:summary" => "summary",
                _ => "narration",
            };

            if id == best_hit_id {
                center_ts = frame.timestamp;
            }

            frames.push(MomentFrame {
                speaker,
                text,
                beat,
                internal,
                expression,
                timestamp: frame.timestamp,
                kind: kind_label.to_string(),
                addressee,
                story_id: frame_story_id,
                input_mode,
            });
        }

        if !frames.is_empty() {
            // If we didn't find center_ts from a hit, use the first frame
            if center_ts == 0 {
                center_ts = frames[0].timestamp;
            }
            moments.push(RawMoment {
                frames,
                relevance: *best_score,
                center_timestamp: center_ts,
            });
        }
    }
    moments
}

/// Retrieve raw conversation moments via semantic search, expanding each hit
/// into a window of surrounding frames. No clarity computation — the LLM
/// handles fuzziness via the character's memory stat.
///
/// `anchor_salient_only: true` restricts which frames may *anchor* a moment
/// to salient kinds (event/outcome/summary) — the authored `# memory_recall:`
/// channel. Window expansion still rides out to the surrounding dialogue, so
/// recalling "the player slayed the dragon" also returns what was said
/// around that moment.
///
/// `self_anchor_speaker: Some(display_name)` restricts anchors to what the
/// character themself lived (see [`frame_is_self_anchor`]) — the reunion
/// recall, where a character should reminisce about their own history with
/// the player rather than a conversation they merely overheard. Overheard
/// lines still ride along in the expansion window.
#[tauri::command]
pub async fn recall_moments(
    session_id: String,
    store_target: String,
    character: Option<String>,
    queries: Vec<String>,
    context_radius: Option<usize>,
    max_moments: Option<usize>,
    before_timestamp: Option<i64>,
    // Spontaneous-recall recency floor (unix seconds): frames older than
    // this never surface. The memory-stat window — see
    // `spontaneousWindowFloorSec` in `$lib/player/memoryRecall`. Cued
    // recall (player-message-driven) passes None: a direct cue reaches the
    // full history, the fidelity rubric handles how garbled it comes back.
    after_timestamp: Option<i64>,
    scope_mode: Option<String>,
    anchor_salient_only: Option<bool>,
    self_anchor_speaker: Option<String>,
    state: State<'_, MemoryState>,
    embed_state: State<'_, TextEmbedState>,
    app: AppHandle,
) -> Result<Vec<RawMoment>, String> {
    let radius = context_radius.unwrap_or(5);
    let max = max_moments.unwrap_or(5);

    if queries.is_empty() {
        return Ok(Vec::new());
    }

    if ScopeMode::parse(scope_mode.as_deref()).blocks_all() {
        return Ok(Vec::new());
    }

    // Get ONNX embedder
    let mut embedder = embed_state.embedder.lock().await;

    // Get the store
    let mut sessions = state.sessions.lock().await;
    let mgr = sessions
        .get_mut(&session_id)
        .ok_or_else(|| format!("Session not found: {session_id}"))?;
    let story_id = mgr.story_id().to_string();

    let store: &mut MemoryStore = if store_target == "story" {
        &mut mgr.story_store
    } else {
        mgr.character_stores
            .get_mut(&store_target)
            .ok_or_else(|| format!("Character store not found: {store_target}"))?
    };

    // Witness visibility: a character reading its own store sees all of it.
    let character_ref = recall_viewer(&store_target, character.as_deref());

    // Recall scope (provenance × horizon). Applied at index time AND in the
    // window-expansion loop below — windows around post-horizon hits would
    // otherwise re-admit hidden neighbor frames.
    let scope = build_scope_filter(store, &story_id, scope_mode.as_deref());

    // The per-store embedding cache is the index; build this call's mask.
    let store_path = store.path().to_path_buf();
    let mut caches = state.embedding_caches.lock().await;
    let cache = get_or_load_cache(&mut caches, &store_path);
    // Normally the background indexing has done this already; when a recall
    // gets there first, say so in the pane all the same.
    if let Some(reason) = adopt_embedder(cache, &mut embedder)? {
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(
                Category::DiskWrite,
                Severity::Info,
                "recall_moments",
                format!(
                    "Rebuilding the memory search index for the {store_target} store: {reason}. The memories themselves are not changed"
                ),
            )
            .with_details(serde_json::json!({
                "store": store_path.display().to_string(),
                "file": embedding_cache_path(&store_path).display().to_string(),
                "derived": true,
                "reason": reason,
            })),
        );
    }
    let mask = prepare_recall(
        store,
        character_ref,
        &mut embedder,
        cache,
        before_timestamp,
        after_timestamp,
        scope.as_ref(),
    )?;

    if mask.eligible_count == 0 {
        return Ok(Vec::new());
    }

    // Search each query separately to avoid term dilution.
    // Short focused queries (clauses) produce better embeddings than
    // one long merged string where proper nouns get buried.
    let trimmed_queries: Vec<&str> = queries
        .iter()
        .map(|q| q.trim())
        .filter(|q| !q.is_empty())
        .collect();

    let mut hit_scores: HashMap<u64, f32> = HashMap::new();

    if !trimmed_queries.is_empty() {
        let query_embeddings = embedder
            .embed_queries(&trimmed_queries)
            .map_err(|e| format!("Query embedding failed: {}", e))?;

        for embedding in &query_embeddings {
            let results = cache.search_masked(embedding, max * 2, &mask.eligible);
            for (frame_id, score) in results {
                let entry = hit_scores.entry(frame_id).or_insert(0.0);
                if score > *entry {
                    *entry = score; // Keep best score per frame across all queries
                }
            }
        }
    }
    drop(caches);

    // Authored-recall channel: only salient frames may anchor a moment.
    // (Ordinary dialogue still enters moments via window expansion below.)
    if anchor_salient_only.unwrap_or(false) {
        hit_scores.retain(|&frame_id, _| {
            store
                .frame_by_id(frame_id)
                .map_or(false, |f| f.kind.as_deref().map_or(false, is_salient_kind))
        });
    }

    // Reunion channel: only what this character lived first-hand may anchor.
    // Never set on the per-exchange search — that is how the wire in
    // `the_new_guard` quotes a prisoner from an earlier shift, and it depends
    // on overheard lines being anchorable.
    if let Some(ref self_name) = self_anchor_speaker {
        hit_scores.retain(|&frame_id, _| {
            store
                .frame_by_id(frame_id)
                .map_or(false, |f| frame_is_self_anchor(&f, self_name))
        });
    }

    if hit_scores.is_empty() {
        return Ok(Vec::new());
    }

    // Apply recency-weighted scoring: gently prefer recent memories.
    // Formula: final_score = cosine_score * (1.0 / (1.0 + age_days * 0.05))
    // Decay: yesterday=95%, 1 week=74%, 1 month=40%, 3 months=18%
    // Salient frames (events/outcomes/summaries) are EXEMPT — a months-old
    // "the player slayed the dragon" should still outrank last week's small
    // talk when the conversation drifts near it.
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    for (&frame_id, score) in hit_scores.iter_mut() {
        if let Ok(frame) = store.frame_by_id(frame_id) {
            if frame.kind.as_deref().map_or(false, is_salient_kind) {
                continue;
            }
            let age_secs = (now_secs - frame.timestamp).max(0) as f64;
            let age_days = age_secs / 86400.0;
            let recency_weight = 1.0 / (1.0 + age_days * 0.05);
            *score *= recency_weight as f32;
        }
    }

    // Expand hits to ±radius ranges, merge overlaps, keep the top `max`.
    let mut merged = merge_hit_ranges(&hit_scores, radius as u64, store.frame_count() as u64);
    merged.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
    merged.truncate(max);

    // Build moments from merged ranges
    let moments = build_moments_from_ranges(
        store,
        &merged,
        &hit_scores,
        character_ref,
        scope.as_ref(),
        before_timestamp,
        after_timestamp,
        &story_id,
    );

    let moment_details: Vec<serde_json::Value> = moments
        .iter()
        .map(|m| {
            serde_json::json!({
                "relevance": m.relevance,
                "center_timestamp": m.center_timestamp,
                "frame_count": m.frames.len(),
            })
        })
        .collect();
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Memory,
            Severity::Safe,
            "recall_moments",
            format!(
                "Recalled {} moments from {} store ({} queries, radius={}{}{})",
                moments.len(),
                store_target,
                queries.len(),
                radius,
                if anchor_salient_only.unwrap_or(false) {
                    ", salient anchors only"
                } else {
                    ""
                },
                match self_anchor_speaker.as_deref() {
                    Some(name) => format!(", anchors limited to what {name} lived"),
                    None => String::new(),
                }
            ),
        )
        .with_details(serde_json::json!({
            // The sidecar is only appended to when this call embedded frames
            // the cache lacked; otherwise the call is read-only.
            "disk": "read (embeddings sidecar appended only when new frames were embedded)",
            "queries": queries,
            "moment_count": moments.len(),
            "moments": moment_details,
            "anchor_salient_only": anchor_salient_only.unwrap_or(false),
            "self_anchor_speaker": self_anchor_speaker,
            "store": store_target,
        })),
    );

    Ok(moments)
}

// --- Salient memories (authored events, session outcomes, END summaries) ---

/// Store an authored salient memory (`# memory_event:` tag).
///
/// Dual-written like dialogue: to the story store and to each witnessing
/// character's store, then embedded immediately. Returns the story-store
/// frame id.
#[tauri::command]
pub async fn store_memory_event(
    session_id: String,
    text: String,
    witnesses: Vec<String>,
    state: State<'_, MemoryState>,
    embed_state: State<'_, TextEmbedState>,
    app: AppHandle,
) -> Result<u64, String> {
    let trimmed = text.trim().to_string();
    if trimmed.is_empty() {
        return Err("memory_event text is empty".to_string());
    }

    let mut sessions = state.sessions.lock().await;
    let mgr = sessions
        .get_mut(&session_id)
        .ok_or_else(|| format!("Session not found: {session_id}"))?;

    let witness_refs: Vec<&str> = witnesses.iter().map(String::as_str).collect();
    let written = mgr
        .write_memory_event(&trimmed, &witness_refs)
        .map_err(|e| e.to_string())?;
    drop(sessions);

    embed_written_frames(
        &trimmed,
        &salient_write_paths(&written),
        &state,
        &embed_state,
        &app,
        "store_memory_event",
    )
    .await;

    let stores: Vec<serde_json::Value> = written
        .iter()
        .map(|w| serde_json::json!({ "store": w.store_label, "frame_id": w.frame_id }))
        .collect();
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Memory,
            Severity::Safe,
            "store_memory_event",
            format!(
                "Salient memory written to {} store(s): \"{}\"",
                written.len(),
                crate::transparency::preview_string(&trimmed, 80)
            ),
        )
        .with_details(serde_json::json!({
            "disk": "write",
            "text": trimmed,
            "witnesses": witnesses,
            "stores": stores,
        })),
    );

    Ok(written.first().map(|w| w.frame_id).unwrap_or(0))
}

/// Fetch the most recent salient frames (events/outcomes/summaries) from a
/// store by kind — the non-semantic reunion query and the deterministic
/// `# memory_recall: outcome` / `random` modes.
///
/// `kinds` restricts which salient kinds are fetched (unknown entries are
/// ignored); omitted means all three.
#[tauri::command]
pub async fn get_salient_frames(
    session_id: String,
    store_target: String,
    limit: Option<usize>,
    kinds: Option<Vec<String>>,
    scope_mode: Option<String>,
    state: State<'_, MemoryState>,
    app: AppHandle,
) -> Result<Vec<TimelineInfo>, String> {
    if ScopeMode::parse(scope_mode.as_deref()).blocks_all() {
        return Ok(Vec::new());
    }
    let limit = limit.unwrap_or(5);

    let sessions = state.sessions.lock().await;
    let mgr = sessions
        .get(&session_id)
        .ok_or_else(|| format!("Session not found: {session_id}"))?;
    let story_id = mgr.story_id().to_string();

    let store = if store_target == "story" {
        &mgr.story_store
    } else {
        mgr.character_stores
            .get(&store_target)
            .ok_or_else(|| format!("Character store not found: {store_target}"))?
    };

    let scope = build_scope_filter(store, &story_id, scope_mode.as_deref());

    // TimelineQuery takes a single kind_prefix, and "agentic:memory:" would
    // over-match facts/beliefs/horizon markers — so one query per salient kind.
    let requested: Vec<&str> = match &kinds {
        Some(ks) => SALIENT_KINDS
            .iter()
            .copied()
            .filter(|k| ks.iter().any(|r| r == k))
            .collect(),
        None => SALIENT_KINDS.to_vec(),
    };

    let mut entries: Vec<TimelineEntry> = Vec::new();
    for kind in requested {
        entries.extend(store.timeline_scoped(
            &TimelineQuery {
                limit: Some(limit),
                kind_prefix: Some(kind.to_string()),
                reverse: true,
                ..Default::default()
            },
            scope.as_ref(),
        ));
    }
    // Session outcomes are same-story ONLY, regardless of scope mode —
    // see `outcome_belongs_to_story`. Cross-story recall is for events,
    // not join/leave logistics.
    entries.retain(|e| {
        outcome_belongs_to_story(e.kind.as_deref(), e.story_id.as_deref(), &story_id)
    });
    entries.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    entries.truncate(limit);
    drop(sessions);

    let entries: Vec<TimelineInfo> = entries.into_iter().map(TimelineInfo::from).collect();
    let _ = app.emit_transparency_log(salient_frames_log(&store_target, &entries));

    Ok(entries)
}

/// Log the returned, scope-filtered text itself. IDs remain useful for auditing,
/// but cannot tell a player what their character is remembering.
fn salient_frames_log(store_target: &str, entries: &[TimelineInfo]) -> TransparencyLogEntry {
    let mut kind_counts: HashMap<&str, usize> = HashMap::new();
    let mut texts = Vec::new();
    let mut memories = Vec::new();
    for e in entries {
        let label = match e.kind.as_deref() {
            Some("agentic:memory:event") => "event",
            Some("agentic:memory:outcome") => "outcome",
            Some("agentic:memory:summary") => "summary",
            _ => "other",
        };
        *kind_counts.entry(label).or_insert(0) += 1;
        let text = e.search_text.as_deref().unwrap_or("(no text stored)");
        texts.push(format!("[{label}] {text}"));
        memories.push(serde_json::json!({
            "text": text,
            "kind": label,
            "frame_id": e.frame_id,
            "timestamp": e.timestamp,
        }));
    }
    TransparencyLogEntry::new(
        Category::Memory,
        Severity::Safe,
        "get_salient_frames",
        if texts.is_empty() {
            format!("No salient memories found in {store_target}")
        } else {
            format!("Memories found in {store_target}: {}", texts.join("\n"))
        },
    )
    .with_details(serde_json::json!({
        "disk": "read",
        "store": store_target,
        "kind_counts": kind_counts,
        "memories": memories,
    }))
}

/// Expand already-located salient frames into full moments (anchor + the
/// dialogue said around it). Serves `# memory_recall: outcome` / `random`,
/// which find their anchors via `get_salient_frames` rather than semantic
/// search.
#[tauri::command]
pub async fn expand_salient_moments(
    session_id: String,
    store_target: String,
    character: Option<String>,
    frame_ids: Vec<u64>,
    context_radius: Option<usize>,
    scope_mode: Option<String>,
    state: State<'_, MemoryState>,
    app: AppHandle,
) -> Result<Vec<RawMoment>, String> {
    if frame_ids.is_empty() || ScopeMode::parse(scope_mode.as_deref()).blocks_all() {
        return Ok(Vec::new());
    }
    let radius = context_radius.unwrap_or(5) as u64;

    let mut sessions = state.sessions.lock().await;
    let mgr = sessions
        .get_mut(&session_id)
        .ok_or_else(|| format!("Session not found: {session_id}"))?;
    let story_id = mgr.story_id().to_string();

    let store: &mut MemoryStore = if store_target == "story" {
        &mut mgr.story_store
    } else {
        mgr.character_stores
            .get_mut(&store_target)
            .ok_or_else(|| format!("Character store not found: {store_target}"))?
    };

    let scope = build_scope_filter(store, &story_id, scope_mode.as_deref());
    let hit_scores: HashMap<u64, f32> = frame_ids.iter().map(|&id| (id, 1.0f32)).collect();
    let merged = merge_hit_ranges(&hit_scores, radius, store.frame_count() as u64);
    let moments = build_moments_from_ranges(
        store,
        &merged,
        &hit_scores,
        recall_viewer(&store_target, character.as_deref()),
        scope.as_ref(),
        None,
        None, // salient expansion is windowless — authored anchors reach any age
        &story_id,
    );
    drop(sessions);

    let _ = app.emit_transparency_log(salient_moments_log(&store_target, &frame_ids, radius, &moments));

    Ok(moments)
}

fn salient_moments_log(
    store_target: &str,
    frame_ids: &[u64],
    radius: u64,
    moments: &[RawMoment],
) -> TransparencyLogEntry {
    let texts: Vec<String> = moments.iter().map(|moment| {
        moment.frames.iter().map(|frame| {
            let label = match frame.kind.as_str() {
                "event" => "Memory event",
                "outcome" => "Outcome",
                "summary" => "Past summary",
                "input" => "Player",
                "narration" => "Narration",
                _ => frame.speaker.as_deref().unwrap_or("Unknown speaker"),
            };
            let to = frame.addressee.as_deref()
                .map(|name| format!(" (to {name})"))
                .unwrap_or_default();
            format!("[{label}{to}] {}", frame.text)
        }).collect::<Vec<_>>().join("\n")
    }).collect();
    TransparencyLogEntry::new(
        Category::Memory,
        Severity::Safe,
        "expand_salient_moments",
        if texts.is_empty() {
            format!("No memory context found in {store_target}")
        } else {
            format!("Recalled with context from {store_target}: {}", texts.join("\n\n"))
        },
    )
    .with_details(serde_json::json!({
        "disk": "read",
        "store": store_target,
        "frame_ids": frame_ids,
        "moment_count": moments.len(),
        "context_radius": radius,
        "moments": moments,
    }))
}

/// System-prompt template for the END-of-story playthrough summary.
/// `{LENGTH}` is replaced with the density-metered length directive.
///
/// This is one of only two PERSISTED interpretive writers (the other is the
/// templated session outcome) — its text is stored verbatim in `.mv2` frames
/// and recalled forever. Hence the canonical-token rule: statements always
/// key the player as "the player". A name found in the transcript is CONTENT
/// (something someone said), never identity — a character once addressed the
/// player by a name leaked from story direction, the summary baked it in,
/// and every later session recalled the wrong person. Names-as-content keeps
/// a misspoken vocative from becoming durable truth, and keeps summaries
/// stable when the player's presented identity changes between sessions.
const SUMMARY_RUBRIC_TEMPLATE: &str = "\
You write a factual summary of a play session of an interactive story, \
for the story's characters to remember later.\n\
\n\
PERSPECTIVE: neutral third person. The player is ALWAYS written as \"the \
player\" — never as any name, even when the transcript uses one. A name is \
content, not identity: if it matters, write \"the player, going by 'Nova',\" \
or \"the player introduced themselves as Bob\". Never write \"I\" or \"you\".\n\
\n\
CAPTURE, in order of importance:\n\
1. What the player accomplished or failed, and how this adventure ended\n\
2. Any desires, promises, or personal revelations the player stated\n\
3. The single most memorable moment\n\
\n\
RULES:\n\
- State only what the transcript shows — never invent\n\
- Never name the story itself — call it \"this adventure\" if needed\n\
- Plain text only: no preamble, no headings, no markdown\n\
- Length: {LENGTH}";

/// Map playthrough density to a summary length directive + token gate.
/// Weight = dialogue_frames / 2 + memory_events * 3 — a short button-press
/// session earns one sentence; a long, eventful playthrough earns paragraphs.
/// max_tokens is the anti-rambling gate (repetitive local models get cut).
fn summary_tier(weight: usize) -> (&'static str, u32) {
    match weight {
        0..=6 => ("exactly one sentence", 60),
        7..=20 => ("2-3 sentences", 140),
        21..=50 => ("one short paragraph (4-6 sentences)", 240),
        _ => ("up to two paragraphs", 420),
    }
}

/// Keep the head and tail of an over-long transcript (the opening and the
/// ending matter most to a performance summary).
fn cap_transcript_middle(s: &str, max_len: usize) -> String {
    if s.len() <= max_len {
        return s.to_string();
    }
    let half = max_len / 2;
    let head_end = s.floor_char_boundary(half);
    let tail_start = s.ceil_char_boundary(s.len() - half);
    format!(
        "{}\n[... middle of session trimmed ...]\n{}",
        &s[..head_end],
        &s[tail_start..]
    )
}

/// Pull this session's transcript out of the story store: dialogue frames
/// plus authored memory events, formatted one line per frame. Returns
/// `(transcript, dialogue_frame_count, memory_event_count)`.
///
/// A player line reads `Player: …` when it was said (typed, wheel, dictated)
/// and `Player chose: …` when it was a story button — the summary model must
/// not take a menu label for something the player said aloud. `&mut` because
/// the input mode lives in the frame payload.
fn format_session_transcript(store: &mut MemoryStore, since_ts: i64) -> (String, usize, usize) {
    let mut lines: Vec<String> = Vec::new();
    let mut dialogue_count = 0usize;
    let mut event_count = 0usize;

    for index in 0..store.frames().len() {
        let frame = &store.frames()[index];
        if frame.timestamp < since_ts || frame.status != FrameStatus::Active {
            continue;
        }
        let Some(text) = frame.search_text.clone().filter(|t| !t.is_empty()) else {
            continue;
        };
        let frame_id = frame.id;
        let kind = frame.kind.clone().unwrap_or_default();
        let speaker = frame.speaker_tag().unwrap_or("Character").to_string();
        match kind.as_str() {
            "agentic:dialogue:input" => {
                dialogue_count += 1;
                let label = player_line_label(store.player_input_mode(frame_id).as_deref());
                lines.push(format!("{label}: {text}"));
            }
            "agentic:dialogue:utterance" => {
                dialogue_count += 1;
                lines.push(format!("{speaker}: {text}"));
            }
            "agentic:dialogue:narration" => {
                dialogue_count += 1;
                lines.push(format!("Narration: {text}"));
            }
            "agentic:memory:event" => {
                event_count += 1;
                lines.push(format!("[Memory event] {text}"));
            }
            _ => {}
        }
    }

    (
        cap_transcript_middle(&lines.join("\n"), 8000),
        dialogue_count,
        event_count,
    )
}

/// Finalize a memory session: write the automatic session outcome, generate
/// and store the END-of-story playthrough summary (Slot 2, 30s timeout), then
/// end the session. Replaces `close_memory_session` on the story END and
/// quit paths.
///
/// Runs entirely in Rust so a fast Exit (component unmount) cannot cancel
/// it — the frontend fire-and-forgets this invoke. Idempotent: an unknown
/// session id is a no-op.
///
/// `outcome_target` is the story's `_memory_outcome` VAR: `both` (default) /
/// `story_only` / `character_only` / `off`. `off` suppresses the summary too —
/// an author who opted out of outcome tracking must not get a surprise
/// performance summary.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn finalize_memory_session(
    session_id: String,
    completed: bool,
    last_knot: Option<String>,
    outcome_target: String,
    story_title: Option<String>,
    participants: Vec<String>,
    generate_summary: bool,
    state: State<'_, MemoryState>,
    embed_state: State<'_, TextEmbedState>,
    llm_state: State<'_, LlmState>,
    app: AppHandle,
) -> Result<(), String> {
    use crate::llm::{ChatCompletionRequest, ChatMessage};

    let total_start = std::time::Instant::now();

    // Take ownership of the manager — finalize owns the session from here.
    // A racing close_memory_session becomes a harmless no-op (and vice versa).
    let mut mgr = {
        let mut sessions = state.sessions.lock().await;
        match sessions.remove(&session_id) {
            Some(m) => m,
            None => return Ok(()), // already closed — idempotent
        }
    };

    // Routing from the story's `_memory_outcome` VAR.
    let (to_story, to_characters) = match outcome_target.as_str() {
        "both" => (true, true),
        "story_only" => (true, false),
        "character_only" => (false, true),
        "off" => (false, false),
        other => {
            eprintln!("[Memory] Unknown _memory_outcome value '{other}' — defaulting to both");
            (true, true)
        }
    };

    // Title kept ONLY for the transparency event — memory-visible text is
    // title-free (canonical "this adventure"; provenance = story_id stamps).
    let story_label = story_title
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| mgr.story_id().to_string());
    let participant_refs: Vec<&str> = participants.iter().map(String::as_str).collect();

    // Embedding happens after the manager is done (embeds acquire the
    // embedder lock; text + written paths are all we need).
    let mut embed_jobs: Vec<(String, Vec<(PathBuf, u64)>)> = Vec::new();
    let mut outcome_stores = 0usize;
    let mut summary_stores = 0usize;
    let mut summary_duration_ms = 0u128;
    let mut summary_skip_reason: Option<String> = None;
    // The texts that actually landed on disk — surfaced verbatim in the
    // Transparency event so an author can INSPECT what was remembered,
    // not just that something was.
    let mut logged_outcome_text: Option<String> = None;
    let mut logged_summary_text: Option<String> = None;

    if to_story || to_characters {
        // 1. Automatic session outcome.
        match mgr.write_session_outcome(
            completed,
            last_knot.as_deref(),
            &participant_refs,
            to_story,
            to_characters,
        ) {
            Ok((outcome_text, written)) => {
                outcome_stores = written.len();
                logged_outcome_text = Some(outcome_text.clone());
                embed_jobs.push((outcome_text, salient_write_paths(&written)));
            }
            Err(e) => eprintln!("[Memory] Failed to write session outcome: {e}"),
        }

        // 2. END-of-story performance summary (completed playthroughs only).
        if completed && generate_summary {
            let session_start_ts = mgr.session_start_ts();
            let (transcript, dialogue_count, event_count) =
                format_session_transcript(mgr.story_store(), session_start_ts);

            if transcript.trim().is_empty() {
                summary_skip_reason = Some("empty session transcript".to_string());
            } else {
                let weight = dialogue_count / 2 + event_count * 3;
                let (length_directive, max_tokens) = summary_tier(weight);

                let client = llm_state.client.lock().await.clone();
                match client {
                    None => summary_skip_reason = Some("no model loaded".to_string()),
                    Some(llm) => {
                        let system = SUMMARY_RUBRIC_TEMPLATE.replace("{LENGTH}", length_directive);
                        // No story title in the prompt — the model can't quote
                        // a title it never sees (titles often contain character
                        // names, which read as people to the summarizer).
                        let mut user = format!(
                            "Session transcript:\n{transcript}\n\n\
                             The player completed this adventure"
                        );
                        if let Some(k) = last_knot.as_deref().filter(|k| !k.is_empty()) {
                            user.push_str(&format!(", reaching \"{k}\""));
                        }
                        user.push('.');

                        let messages =
                            vec![ChatMessage::system(system), ChatMessage::user(user)];
                        let mut request = ChatCompletionRequest::new(messages);
                        // Slot 2 = memory-summarization family;
                        // static rubric prefix stays KV-cached across calls.
                        request.id_slot = Some(2);
                        request.cache_prompt = Some(true);
                        request = request.with_temperature(0.3).with_max_tokens(max_tokens);

                        // Hard 30s cap: a crashed or endlessly-rambling llama
                        // instance must not hold story loading hostage. The
                        // max_tokens gate above bounds repetition within it.
                        let llm_start = std::time::Instant::now();
                        let result = tokio::time::timeout(
                            std::time::Duration::from_secs(30),
                            llm.chat(&request),
                        )
                        .await;
                        summary_duration_ms = llm_start.elapsed().as_millis();

                        match result {
                            Err(_) => {
                                summary_skip_reason =
                                    Some("summary LLM call timed out after 30s".to_string());
                            }
                            Ok(Err(e)) => {
                                summary_skip_reason = Some(format!(
                                    "summary LLM call failed: {}",
                                    &e[..e.len().min(120)]
                                ));
                            }
                            Ok(Ok(response)) => {
                                let text =
                                    response.content().unwrap_or("").trim().to_string();
                                if text.is_empty() {
                                    summary_skip_reason =
                                        Some("summary LLM returned empty text".to_string());
                                } else {
                                    // Stored title-free: the frame's
                                    // agentic:story_id stamp (write_salient_frame)
                                    // is the provenance; recall labels it
                                    // "another adventure" at render time.
                                    match mgr.write_memory_summary(
                                        &text,
                                        &participant_refs,
                                        to_story,
                                        to_characters,
                                    ) {
                                        Ok(written) => {
                                            summary_stores = written.len();
                                            logged_summary_text = Some(text.clone());
                                            embed_jobs
                                                .push((text, salient_write_paths(&written)));
                                        }
                                        Err(e) => {
                                            summary_skip_reason = Some(format!(
                                                "summary write failed: {e}"
                                            ));
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 3. SessionEnd frame + flush + index snapshots (blocking I/O off this thread).
    tokio::task::spawn_blocking(move || mgr.end_session().map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("Task join error: {e}"))??;

    // 4. Write-time embeddings for whatever landed.
    for (text, written) in &embed_jobs {
        embed_written_frames(
            text,
            written,
            &state,
            &embed_state,
            &app,
            "finalize_memory_session",
        )
        .await;
    }

    // 5. One rich pane event telling the whole finalization story — with the
    // TEXTS that were written, verbatim, so an author can inspect what the
    // characters will remember (message shows a summary preview; details
    // carry the full outcome sentence + full summary).
    let message = match &logged_summary_text {
        Some(summary) => format!(
            "Session finalized ({}): outcome → {} store(s), summary → {} store(s): \"{}\"",
            if completed { "completed" } else { "left partway" },
            outcome_stores,
            summary_stores,
            crate::transparency::preview_string(summary, 160),
        ),
        None => format!(
            "Session finalized ({}): outcome → {} store(s), no summary{}",
            if completed { "completed" } else { "left partway" },
            outcome_stores,
            summary_skip_reason
                .as_deref()
                .map(|r| format!(" ({r})"))
                .unwrap_or_default(),
        ),
    };
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Memory,
            Severity::Safe,
            "finalize_memory_session",
            message,
        )
        .with_details(serde_json::json!({
            "disk": "write",
            "session_id": session_id,
            "completed": completed,
            "last_knot": last_knot,
            "outcome_target": outcome_target,
            "story_label": story_label,
            "participants": participants,
            "outcome_text": logged_outcome_text,
            "summary_text": logged_summary_text,
            "summary_generated": summary_stores > 0,
            "summary_skip_reason": summary_skip_reason,
            "summary_llm_ms": summary_duration_ms,
            "total_ms": total_start.elapsed().as_millis(),
        })),
    );

    Ok(())
}

/// Generate LLM-driven search terms from a conversation exchange.
///
/// Uses Slot 1 to avoid evicting Slot 0's KV cache. The prompt is minimal
/// (~100 tokens system + ~100 tokens input) and asks for 3 short phrases
/// that capture the *topics* of the conversation, not meta-words like
/// "remember" or "told you".
///
/// Returns an empty Vec on any failure (malformed JSON, empty input, etc.)
/// so the caller can fall back to keyword extraction.
#[tauri::command]
pub async fn generate_search_terms(
    character_msg: String,
    player_msg: String,
    beat_context: String,
    llm_state: State<'_, LlmState>,
    app: AppHandle,
) -> Result<Vec<String>, String> {
    use crate::llm::{ChatCompletionRequest, ChatMessage};

    // Gate: need at least some input to work with
    if character_msg.trim().is_empty()
        && player_msg.trim().is_empty()
        && beat_context.trim().is_empty()
    {
        return Ok(Vec::new());
    }

    // Get LLM client
    let client_guard = llm_state.client.lock().await;
    let llm = client_guard
        .as_ref()
        .ok_or_else(|| "No model loaded".to_string())?
        .clone();
    drop(client_guard);

    // Build minimal prompt
    let system = "Extract 3 search terms from this conversation to find relevant memories. \
                  Return ONLY a JSON array of 3 short phrases (2-4 words each). \
                  Focus on TOPICS and NAMES, not meta-words like \"remember\" or \"told you\".";

    let mut exchange = String::new();
    if !character_msg.trim().is_empty() {
        exchange.push_str(&format!(
            "Character: \"{}\"\n",
            &character_msg[..character_msg.len().min(200)]
        ));
    }
    if !player_msg.trim().is_empty() {
        exchange.push_str(&format!(
            "Player: \"{}\"\n",
            &player_msg[..player_msg.len().min(200)]
        ));
    }
    if !beat_context.trim().is_empty() {
        exchange.push_str(&format!(
            "Beat: \"{}\"\n",
            &beat_context[..beat_context.len().min(200)]
        ));
    }

    let messages = vec![
        ChatMessage::system(system),
        ChatMessage::user(exchange.clone()),
    ];

    let mut request = ChatCompletionRequest::new(messages);
    request.id_slot = Some(1); // Pin to Slot 1 — preserve Slot 0's KV cache
    request.cache_prompt = Some(false); // No cache needed for tiny one-shot queries
    request = request.with_temperature(0.3);
    // Exactly three short strings, as a grammar (no thinking headroom here:
    // this call never added one, so the switch-off body is unchanged).
    let (request, _structured) = apply_structured_output(
        request,
        Some(search_terms_format()),
        Some(60),
        0,
        crate::fs::get_settings().llm.json_grammar,
    );

    let start = std::time::Instant::now();
    let result = llm.chat(&request).await;
    let duration_ms = start.elapsed().as_millis();

    match result {
        Ok(response) => {
            let raw = response.content().unwrap_or("").trim().to_string();

            // Strip markdown code fences if present
            let json_str = raw
                .trim_start_matches("```json")
                .trim_start_matches("```")
                .trim_end_matches("```")
                .trim();

            // Try to parse as JSON array of strings
            let terms: Vec<String> = match serde_json::from_str::<Vec<String>>(json_str) {
                Ok(arr) => arr
                    .into_iter()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty() && s.len() < 100)
                    .take(3)
                    .collect(),
                Err(_) => {
                    // Fallback: try to extract quoted strings from garbled output
                    let mut fallback = Vec::new();
                    for part in json_str.split('"') {
                        let trimmed = part
                            .trim()
                            .trim_matches(|c: char| c == ',' || c == '[' || c == ']')
                            .trim();
                        if !trimmed.is_empty() && trimmed.len() > 1 && trimmed.len() < 100 {
                            fallback.push(trimmed.to_string());
                            if fallback.len() >= 3 {
                                break;
                            }
                        }
                    }
                    fallback
                }
            };

            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(
                    Category::Llm,
                    Severity::Safe,
                    "generate_search_terms",
                    format!(
                        "Generated {} search terms in {}ms (slot 1)",
                        terms.len(),
                        duration_ms
                    ),
                )
                .with_details(serde_json::json!({
                    "terms": terms,
                    "raw_response": &raw[..raw.len().min(200)],
                    "duration_ms": duration_ms,
                })),
            );

            Ok(terms)
        }
        Err(e) => {
            let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                Category::Llm,
                Severity::Safe,
                "generate_search_terms",
                format!("Search term generation failed: {}", &e[..e.len().min(100)]),
            ));

            // Return empty — caller falls back to keyword extraction
            Ok(Vec::new())
        }
    }
}

// --- Memory Compaction ---

/// The compaction system prompt — IDENTICAL for every character.
///
/// Slot 2 holds one KV state. Five per-tier system prompts sharing only their
/// first line meant a cast with mixed memory stats re-prefilled ~400 tokens
/// on every compaction, and `warm_compaction_slot` could only ever prime one
/// of them. The invariant half lives here, cached once for the session; the
/// per-tier fidelity rules ride the head of the user message, which is
/// uncacheable anyway because the moments change every time.
const COMPACTION_SYSTEM: &str = "\
You summarize raw dialogue into short memory statements for a story character.\n\
\n\
PERSPECTIVE — three roles, never confuse them:\n\
  \"You:\"    = the character. Lines YOU spoke.\n\
  \"Player:\" = the person you talk to.\n\
  Any other name = SOMEONE ELSE who was there. You only OVERHEARD them.\n\
\n\
You were present for every line below, but you did NOT say the ones carrying\n\
someone else's name. Never retell another person's line as your own words,\n\
your own action, or something that happened to you.\n\
WRONG: \"You remember first meeting Bobby in your office\"\n\
       (that was Briggs's office and Briggs's line — you were only present)\n\
RIGHT: \"You heard Briggs tell Bobby he wouldn't last the week\"\n\
WRONG: \"You got drunk at Vinny's\" (that was the player, not you)\n\
RIGHT: \"You remember the player got drunk at Vinny's — you told him to lay off the sauce\"\n\
\n\
TWO CHANNELS — every statement goes in exactly one:\n\
  \"said\"  = what YOU said or did, and what the Player said or did TO YOU.\n\
            Second person: \"You remember...\"\n\
  \"heard\" = what someone ELSE said or did in front of you. ALWAYS name them:\n\
            \"You heard Briggs say...\", \"Viktor told the player...\"\n\
            Never open a \"heard\" statement with \"You remember saying\".\n\
If you are unsure who spoke a line, put it in \"heard\" and name the speaker.\n\
\n\
THE PLAYER IS A ROLE, NOT A NAME — statements always say \"the player\":\n\
- Never rekey the player to a name. A name belongs to the player ONLY if\n\
  the PLAYER's own lines state it (\"Player: I'm James\"). A name that you\n\
  or anyone else merely used when speaking TO them is just something said.\n\
WRONG: \"You told Sarah about the block\" (\"Sarah\" came from YOUR line —\n\
       the label says it was spoken (to the player))\n\
RIGHT: \"You told the player about the block\"\n\
RIGHT: \"You addressed the player as 'Sarah' at some point\"\n\
RIGHT: \"The player introduced themselves as James\"\n\
\n\
RULES:\n\
- Write SUMMARY STATEMENTS about what happened, NOT dialogue\n\
- Include what YOU said, warned, or learned about people, places, or events — not just what the player did\n\
- COMBINE related info into ONE statement — never repeat the same topic across statements\n\
\n\
The RECALL FIDELITY block at the top of the next message decides how much\n\
detail survives and how many statements to write. Follow it exactly — it is\n\
this character's memory, and it overrides your instinct to be thorough. Its\n\
statement maximum is the TOTAL across both channels.\n\
\n\
BELIEF CHANNEL — \"player_known_as\": if (and ONLY if) the PLAYER's own\n\
lines state their name (\"Player: I'm James\", \"Player: call me Nova\"),\n\
put that name in \"player_known_as\". A name YOU or anyone else used when\n\
addressing them is NOT evidence — omit the field entirely then.\n\
\n\
Respond with JSON only, \"player_known_as\" FIRST when present:\n\
{\"player_known_as\": \"...\", \"said\": [\"...\", ...], \"heard\": [\"...\", ...]}\n\
Without name evidence: {\"said\": [\"...\", ...], \"heard\": [\"...\", ...]}\n\
Either list may be empty.";

/// Per-tier fidelity block for memory stat 1-2 (Fragmentary).
const FIDELITY_FRAGMENTARY: &str = "\
RECALL FIDELITY: fragmentary — only flashes and fragments survive.\n\
- NEVER copy or rephrase the raw dialogue directly\n\
- Only the strongest emotions and most vivid single details survive\n\
- A name, a feeling, a flash — nothing connected\n\
- Write fragments: \"Something about basketball... months ago?\"\n\
- Recent (today): A topic and a feeling, but not words\n\
- Older (days+): Almost nothing — \"we talked about this once\"\n\
Maximum 3 statements. Each ≤ 25 words.";

/// Per-tier fidelity block for memory stat 3-4 (Hazy).
const FIDELITY_HAZY: &str = "\
RECALL FIDELITY: hazy — only strong emotions and major facts survive.\n\
- NEVER copy or rephrase the raw dialogue directly\n\
- Emotional tone survives (tense? warm? awkward?) but not exact words\n\
- Major facts (names, big events) but not details\n\
- Be vague: \"They said something about basketball\" not exact quotes\n\
- Recent (today/yesterday): Topic and feeling clear, words blurry\n\
- Older (days ago): Just fragments — a name, a feeling\n\
- Old (weeks+): \"You talked about this once\" — barely anything\n\
Maximum 4 statements. Each ≤ 25 words.";

/// Per-tier fidelity block for memory stat 5-6 (Average).
const FIDELITY_AVERAGE: &str = "\
RECALL FIDELITY: average — you remember the gist and the emotional tone.\n\
- NEVER copy or rephrase the raw dialogue directly\n\
- Capture meaning and feeling: \"The player told you they don't like basketball — you felt dumb for assuming\"\n\
- Recent (today/yesterday): Clear detail, vivid emotion\n\
- Older (days ago): The gist is there but specifics blur\n\
- Old (weeks+): Only major facts survive: \"The player mentioned a sister\"\n\
- Ancient (months+): Vague impression: \"You talked about sports once, it didn't go well\"\n\
Maximum 5 statements. Each ≤ 25 words.";

/// Per-tier fidelity block for memory stat 7-8 (Sharp).
const FIDELITY_SHARP: &str = "\
RECALL FIDELITY: sharp — you remember conversations with strong detail.\n\
- Recent key facts can be recalled directly; older ones should be summarized\n\
- Include specific facts, feelings, and your emotional reaction\n\
- Names, locations, and character traits you learned are important — preserve them\n\
- Recent (today/yesterday): Near-verbatim detail with precise emotion\n\
- Older (days ago): Clear meaning, strong detail, wording may drift\n\
- Old (weeks ago): Good recall of facts and feelings, some details softened\n\
- Ancient (months+): Still remember the gist and strong emotions clearly\n\
Maximum 5 statements. Each ≤ 30 words.";

/// Per-tier fidelity block for memory stat 9-10 (Photographic).
const FIDELITY_PHOTOGRAPHIC: &str = "\
RECALL FIDELITY: photographic — nothing is lost, regardless of time.\n\
- Include exact words the player used, your precise emotional reaction\n\
- Names, locations, and character traits you learned are important — preserve them\n\
- Quote the player when relevant: \"The player said 'I hate basketball'\"\n\
- Include your feelings: \"You felt foolish when you assumed they liked sports\"\n\
- All timeframes are equally vivid — no fuzziness regardless of age\n\
Maximum 5 statements. Each ≤ 30 words.";

/// Select the per-tier fidelity block based on memory stat.
fn fidelity_for_memory_stat(stat: u8) -> &'static str {
    match stat {
        1..=2 => FIDELITY_FRAGMENTARY,
        3..=4 => FIDELITY_HAZY,
        5..=6 => FIDELITY_AVERAGE,
        7..=8 => FIDELITY_SHARP,
        9..=10 => FIDELITY_PHOTOGRAPHIC,
        // Stat 0 should be gated upstream; treat unexpected values as average
        _ => FIDELITY_AVERAGE,
    }
}

/// Hard ceiling on compaction output.
///
/// The widest tier asks for 5 statements of ≤30 words ≈ 255 tokens with the
/// JSON scaffolding. The old 1024 left a ~770-token runaway tail that decodes
/// at ~11 tok/s while contending with the dialogue the player is waiting for.
/// The `stop` sequence ends well-formed output long before this; truncation is
/// already repaired by `salvage_partial_memories`.
const COMPACTION_MAX_TOKENS: u32 = 320;

/// Compaction reply schema for llama.cpp `response_format`: the two channels
/// the rubric describes, `player_known_as` first when present. Caps match the
/// widest tier (5 statements of ≤30 words) with room to spare.
fn compaction_format() -> serde_json::Value {
    serde_json::json!({
        "type": "json_schema",
        "json_schema": {
            "name": "memory_compaction",
            "strict": true,
            "schema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "player_known_as": { "type": "string", "maxLength": 60 },
                    "said": { "type": "array", "items": { "type": "string", "maxLength": 240 }, "maxItems": 12 },
                    "heard": { "type": "array", "items": { "type": "string", "maxLength": 240 }, "maxItems": 12 }
                },
                "required": ["said", "heard"]
            }
        }
    })
}

/// Search-terms reply schema: exactly three short phrases.
fn search_terms_format() -> serde_json::Value {
    serde_json::json!({
        "type": "json_schema",
        "json_schema": {
            "name": "memory_search_terms",
            "strict": true,
            "schema": {
                "type": "array",
                "items": { "type": "string", "maxLength": 60 },
                "minItems": 3,
                "maxItems": 3
            }
        }
    })
}

/// Format a timestamp as a human-readable relative time string.
fn format_time_ago(timestamp: i64) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let diff = (now - timestamp).max(0);
    if diff < 60 {
        "just now".to_string()
    } else if diff < 3600 {
        format!("{} minutes ago", diff / 60)
    } else if diff < 86400 {
        format!("{} hours ago", diff / 3600)
    } else if diff < 172800 {
        "yesterday".to_string()
    } else {
        format!("{} days ago", diff / 86400)
    }
}

/// Compaction output, split by who the memory belongs to.
///
/// The split is the whole point: a character store is witness-scoped, so a
/// recalled window mixes the character's own lines with lines they merely
/// overheard. Keeping the two apart all the way into the prompt is what stops
/// a character speaking someone else's memory as their own.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CompactedMemories {
    /// What the character said or did, and what the player said to them.
    pub said: Vec<String>,
    /// What someone ELSE said or did in the character's presence.
    pub heard: Vec<String>,
    /// Statements with no channel: the model answered in the old single-list
    /// shape, or output was salvaged from truncated JSON. NOT a compatibility
    /// shim — it is the bucket for "we do not know who this belongs to", and
    /// it is rendered without any authorship claim. Folding it into `said`
    /// would silently recreate the bug this split exists to fix.
    pub unattributed: Vec<String>,
    /// The name the PLAYER gave the character in these moments, when the
    /// player's OWN lines establish one ("Player: I'm James") — the belief
    /// channel. None when no self-introduction is in evidence; a name the
    /// character merely used toward them is never emitted (the rubric's
    /// evidence rule). The frontend writes it as the `player.known_as` fact
    /// in this character's store. FIRST key in the emitted JSON: the stop
    /// sequence `"]}"` fires at the end of the arrays, so a trailing scalar
    /// would be eaten with it.
    pub player_known_as: Option<String>,
}

impl CompactedMemories {
    #[must_use]
    pub fn len(&self) -> usize {
        self.said.len() + self.heard.len() + self.unattributed.len()
    }
}

/// Parse the compaction LLM's reply into channels.
///
/// Layered, most-trusted first:
/// 1. Parse the response as-is. A complete, pretty-printed object ends in
///    `]\n}` — repairing that first (as this used to) turns valid JSON into
///    garbage and drops the whole turn into salvage.
/// 2. Re-append the `]}` the `stop` sequence eats, then parse again. With
///    `#[serde(default)]` on every key, a truncated `{"said": ["a", "b"` still
///    yields `said = [a, b]`.
/// 3. Salvage complete quoted strings from whatever is left → `unattributed`.
///
/// A legacy `{"memories": [...]}` body also lands in `unattributed`: the model
/// ignored the two-channel schema, so its authorship claims are unverified.
fn parse_compaction_response(raw: &str) -> CompactedMemories {
    #[derive(Deserialize, Default)]
    struct CompactionResponse {
        #[serde(default)]
        said: Vec<String>,
        #[serde(default)]
        heard: Vec<String>,
        /// The pre-two-channel shape, from a model that ignored the schema.
        #[serde(default)]
        memories: Vec<String>,
        /// Belief channel — see [`CompactedMemories::player_known_as`].
        #[serde(default)]
        player_known_as: Option<String>,
    }

    let json_str = raw
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();

    let clean = |v: Vec<String>| -> Vec<String> {
        v.into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect()
    };

    let parsed = serde_json::from_str::<CompactionResponse>(json_str)
        .ok()
        .or_else(|| {
            // The stop sequence strips the closing "]}" — put it back.
            let repaired = format!(
                "{}]}}",
                json_str.trim_end_matches(|c: char| c == ',' || c.is_whitespace())
            );
            serde_json::from_str::<CompactionResponse>(&repaired).ok()
        });

    match parsed {
        Some(resp) => CompactedMemories {
            said: clean(resp.said),
            heard: clean(resp.heard),
            unattributed: clean(resp.memories),
            player_known_as: resp
                .player_known_as
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
        },
        None => CompactedMemories {
            unattributed: salvage_partial_memories(json_str),
            ..Default::default()
        },
    }
}

/// Extract complete quoted strings from a truncated JSON response.
/// Given `{"said": ["good stmt", "another good one", "truncat`,
/// returns vec!["good stmt", "another good one"] — partial strings are dropped.
fn salvage_partial_memories(raw: &str) -> Vec<String> {
    let mut results = Vec::new();
    let mut in_string = false;
    let mut escaped = false;
    let mut start = 0;
    // The string following the "player_known_as" key is a NAME, not a
    // memory statement — skipping only the key would salvage a bare "James"
    // into unattributed.
    let mut skip_next_value = false;
    for (i, ch) in raw.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && in_string {
            escaped = true;
            continue;
        }
        if ch == '"' {
            if in_string {
                let s = &raw[start..i];
                let trimmed = s.trim();
                // Skip the schema's own key names and empty strings — without
                // this, "said"/"heard" become memory statements.
                if skip_next_value {
                    skip_next_value = false;
                } else if trimmed == "player_known_as" {
                    skip_next_value = true;
                } else if !trimmed.is_empty()
                    && !matches!(trimmed, "memories" | "said" | "heard")
                {
                    results.push(trimmed.to_string());
                }
                in_string = false;
            } else {
                in_string = true;
                start = i + 1; // byte after the opening quote
            }
        }
    }
    results
}

/// Is this frame's speaker the character we are compacting for?
///
/// A case-insensitive name comparison, and that is load-bearing. Character
/// stores are witness-scoped, so most frames in a busy store were spoken by
/// SOMEONE ELSE; this is the only thing separating "you said it" from "you
/// heard it". It works because both sides live in the same namespace: the
/// write path stores the speaker as a display name
/// (`resolveToCharacterDisplayName` at every `storeDialogue` call site), the
/// frontend re-normalizes every frame speaker through `resolveSlotSpeakerName`
/// before compaction, and `character_name` is that same display name.
fn frame_is_self(speaker: Option<&str>, character_name: &str) -> bool {
    speaker.is_some_and(|s| s.trim().eq_ignore_ascii_case(character_name.trim()))
}

/// Render one frame's speaker label for the compaction prompt.
///
/// Three roles, never collapsed: `You` (the character), `Player`, and any
/// other name (someone whose line the character only witnessed).
/// Salient frames keep their bracketed labels untouched.
///
/// Unlike `formatRecentExchanges` in `$lib/dialoguePrompt` (live prompt,
/// where "(to player)" stays implicit), the compaction evidence stream
/// renders the player addressee EXPLICITLY: `You (to the player): ...no
/// small feat, Sarah.` The addressee is the one piece of stored ground
/// truth that contradicts a misspoken vocative — dropping it exactly when
/// the character said someone else's name is how a wrong name got promoted
/// into "who the player is".
fn compaction_speaker_label(frame: &MomentFrame, character_name: &str) -> String {
    if matches!(frame.kind.as_str(), "event" | "outcome" | "summary") {
        return frame.speaker.clone().unwrap_or_else(|| "[Memory event]".to_string());
    }

    let addressee = frame.addressee.as_deref().map(str::trim).filter(|a| !a.is_empty());
    let to_suffix = match addressee {
        None => String::new(),
        Some(a) if a.eq_ignore_ascii_case("player") => " (to the player)".to_string(),
        Some(a) if a.eq_ignore_ascii_case(character_name.trim()) => " (to you)".to_string(),
        Some(a) => format!(" (to {a})"),
    };

    match frame.speaker.as_deref() {
        // A clicked story button is something the player DID, not something
        // they said to anyone: `Player chose: Return to hub`, no addressee.
        None if is_choice_input_mode(frame.input_mode.as_deref()) => {
            player_line_label(frame.input_mode.as_deref()).to_string()
        }
        None => format!("Player{to_suffix}"),
        Some(_) if frame_is_self(frame.speaker.as_deref(), character_name) => {
            format!("You{to_suffix}")
        }
        Some(other) => format!("{other}{to_suffix}"),
    }
}

/// Format raw moments into the user prompt for compaction.
///
/// Each moment is separated with `--- Memory N (time ago) ---` markers.
/// Center frames (the semantic search hit) are prefixed with `>` so the
/// compaction LLM knows why that memory was retrieved.
/// Every line is labeled `You:` / `Player:` / `<someone else>:` — see
/// `compaction_speaker_label`.
/// When `player_message` is non-empty, the prompt instructs the LLM to
/// summarize memories relevant to what the player said.
fn format_moments_for_compaction(
    character_name: &str,
    beat_text: &str,
    player_message: &str,
    raw_moments: &[RawMoment],
    fidelity: &str,
    current_story_id: &str,
    player_display_name: Option<&str>,
) -> String {
    // Fidelity first: it is the one instruction that must survive a long
    // moment list, and it lives here rather than in the system prompt so
    // slot 2's cached prefix is the same for every character.
    let mut out = format!("{}\n\nYou are {}.\n\n", fidelity, character_name);

    // Participants line — ALWAYS present. Presence is provable from the
    // frames: whoever spoke or was addressed was there; the player always
    // is (every store is a witness-scoped record of scenes the player was
    // in). This is the ground truth that stops a name inside a spoken line
    // ("...no small feat, Sarah") from being read as a person in the room —
    // the exact promotion that once rekeyed a character's whole memory of
    // the player. (A silent never-addressed witness isn't listed, but no
    // line attributes words to them either.)
    let present: Vec<&str> = {
        let mut names: Vec<&str> = raw_moments
            .iter()
            .flat_map(|m| m.frames.iter())
            .filter(|f| !matches!(f.kind.as_str(), "event" | "outcome" | "summary"))
            .flat_map(|f| {
                f.speaker
                    .as_deref()
                    .into_iter()
                    .chain(f.addressee.as_deref())
            })
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .filter(|n| {
                !n.eq_ignore_ascii_case("player") && !n.eq_ignore_ascii_case("the player")
            })
            .filter(|n| !frame_is_self(Some(n), character_name))
            .collect();
        names.sort_unstable();
        names.dedup();
        names
    };
    let others_present = if present.is_empty() {
        String::new()
    } else {
        format!(", {}", present.join(", "))
    };
    out.push_str(&format!(
        "People present in these memories: you, the player{others_present}. \
         A name inside a spoken line is something someone SAID — never proof \
         of who was present or who the player is. Anyone named who is not in \
         this list was only mentioned, not there.\n\n"
    ));

    // Identity context: when the caller already KNOWS what this character
    // calls the player, the compactor stops being a name-resolver entirely —
    // a stray vocative demotes from "evidence" to "something said".
    // Statements still key "the player" (canonical token).
    if let Some(name) = player_display_name.map(str::trim).filter(|n| !n.is_empty()) {
        out.push_str(&format!(
            "You know the player as \"{name}\" — still write \"the player\" \
             in statements.\n\n"
        ));
    }

    if !player_message.is_empty() {
        out.push_str(&format!(
            "The player just said: \"{}\"\n\
             Use this ONLY to decide which memories below are RELEVANT. \
             Do NOT create or infer memories from this statement — \
             only summarize what is actually written in the Memory sections below.\n\n",
            player_message
        ));
    }

    out.push_str(&format!("Current scene direction:\n{}\n\n", beat_text));

    // Guide the LLM to cover both the player's topic and the scene direction
    if !player_message.is_empty() {
        out.push_str(
            "SPLIT your statements:\n\
             - Half about what the PLAYER discussed (topics, questions, facts they shared)\n\
             - Half about the SCENE DIRECTION (what's happening in the story)\n\
             If nothing in the memories relates to one side, skip it — fewer statements is fine.\n\n"
        );
    }

    // Sort moments chronologically so the compaction LLM sees a coherent
    // timeline. Without this, moments from different sessions are interleaved
    // by relevance score, which can confuse the LLM into merging or
    // contradicting memories.
    let mut sorted_moments: Vec<&RawMoment> = raw_moments.iter().collect();
    sorted_moments.sort_by_key(|m| m.center_timestamp);

    // Cross-story moments get a render-time "another adventure" label,
    // derived by comparing the frame stamp against the CURRENT story — the
    // same frame relabels itself as the player moves between stories.
    // Fails toward same-story: unstamped (pre-2026-06) frames and callers
    // that pass no current story id never produce a false "another
    // adventure".
    let moment_is_elsewhere = |m: &RawMoment| -> bool {
        if current_story_id.is_empty() {
            return false;
        }
        m.frames
            .iter()
            .find(|f| f.timestamp == m.center_timestamp)
            .and_then(|f| f.story_id.as_deref())
            .or_else(|| m.frames.iter().find_map(|f| f.story_id.as_deref()))
            .is_some_and(|s| s != current_story_id)
    };
    let mut any_elsewhere = false;

    for (i, moment) in sorted_moments.iter().enumerate() {
        let time_ago = format_time_ago(moment.center_timestamp);
        let elsewhere = moment_is_elsewhere(moment);
        any_elsewhere |= elsewhere;
        let adventure = if elsewhere { ", another adventure" } else { "" };
        out.push_str(&format!(
            "--- Memory {} ({}{}) ---\n",
            i + 1,
            time_ago,
            adventure
        ));
        for frame in &moment.frames {
            let speaker = compaction_speaker_label(frame, character_name);
            let prefix = if frame.timestamp == moment.center_timestamp {
                "> "
            } else {
                ""
            };
            out.push_str(&format!("{}{}: {}\n", prefix, speaker, frame.text));
            if let Some(expr) = &frame.expression {
                if !expr.is_empty() {
                    out.push_str(&format!("  [feeling: {}]\n", expr));
                }
            }
            if let Some(internal) = &frame.internal {
                if !internal.is_empty() {
                    out.push_str(&format!("  [thinking: {}]\n", internal));
                }
            }
        }
        out.push_str("---\n\n");
    }

    // Salient frames are significant by definition — without this hint, a
    // big moment competes for statement slots against ordinary chat and
    // loses. (Fidelity still scales with the memory-stat rubric: a hazy
    // character garbles the note, a photographic one quotes it.)
    let has_salient = sorted_moments.iter().any(|m| {
        m.frames
            .iter()
            .any(|f| matches!(f.kind.as_str(), "event" | "outcome" | "summary"))
    });
    if has_salient {
        out.push_str(
            "Lines labeled [Memory event], [Outcome], or [Past summary] are \
             deliberately recorded memories — significant by definition. \
             Preserve EACH as its own statement, and keep [Memory event] \
             wording as close to the original as your memory allows. They are \
             your own recorded memories: put them in \"said\".\n\n",
        );
    }

    // Third-party hint, emitted ONLY when someone else actually spoke in these
    // moments. A character's store is witness-scoped, so a busy scene leaves
    // other people's lines in it; without this the model narrates them as the
    // character's own. Conditional like the salient hint above: single-character
    // stories pay nothing and keep a byte-identical prompt.
    let others: Vec<&str> = {
        let mut names: Vec<&str> = sorted_moments
            .iter()
            .flat_map(|m| m.frames.iter())
            .filter(|f| !matches!(f.kind.as_str(), "event" | "outcome" | "summary"))
            .filter_map(|f| f.speaker.as_deref())
            .filter(|s| !frame_is_self(Some(s), character_name))
            .collect();
        names.sort_unstable();
        names.dedup();
        names
    };
    if !others.is_empty() {
        out.push_str(&format!(
            "You were present for all of this, but you did NOT say the lines \
             labeled with someone else's name ({}). Those are lines you \
             OVERHEARD — put them in \"heard\" and name who said them. Never \
             retell one as your own words, your own action, or something that \
             happened to you.\n\n",
            others.join(", ")
        ));
    }

    // Choice hint, emitted ONLY when a clicked button is actually present
    // (histories without one keep a byte-identical prompt). Without it the
    // model retold a menu label as a line of dialogue.
    let has_choice = sorted_moments.iter().any(|m| {
        m.frames
            .iter()
            .any(|f| f.speaker.is_none() && is_choice_input_mode(f.input_mode.as_deref()))
    });
    if has_choice {
        out.push_str(
            "Lines labeled \"Player chose\" are options the player picked from \
             a menu — decisions they made, not words they spoke. Remember the \
             decision when it mattered; never quote it as something the \
             player said, and ignore ones that only moved between places.\n\n",
        );
    }

    // Cross-story usage rule, emitted ONLY when an "another adventure"
    // moment is actually present (single-story histories keep a
    // byte-identical prompt). The label must survive INTO the statements —
    // that is how the dialogue model downstream knows a memory is from a
    // different world.
    if any_elsewhere {
        out.push_str(
            "Memories marked \"another adventure\" happened in a DIFFERENT \
             story world with this same player. They shape how you feel about \
             the player and how you speak to them — they are NOT events of \
             the current adventure. Begin each statement drawn from one with \
             \"In another adventure, ...\".\n\n",
        );
    }

    out
}

/// Warm up Slot 2 KV cache with the compaction rubric for a given memory stat.
/// Sends a minimal completion (max_tokens=1) so the system prompt is cached
/// before the first real compaction call.
#[tauri::command]
pub async fn warm_compaction_slot(
    memory_stat: u8,
    llm_state: State<'_, LlmState>,
) -> Result<(), String> {
    use crate::llm::{ChatCompletionRequest, ChatMessage};

    let client_guard = llm_state.client.lock().await;
    let llm = client_guard
        .as_ref()
        .ok_or_else(|| "No model loaded".to_string())?
        .clone();
    drop(client_guard);

    // The system prompt is now the same for every character, so one warm
    // primes slot 2 for the whole cast. `memory_stat` is kept on the command
    // (Bridge signature) but no longer selects anything.
    let _ = memory_stat;
    let messages = vec![
        ChatMessage::system(COMPACTION_SYSTEM.to_string()),
        ChatMessage::user(".".to_string()),
    ];

    let mut request = ChatCompletionRequest::new(messages);
    request.id_slot = Some(2);
    request.cache_prompt = Some(true);
    request = request.with_max_tokens(1).with_temperature(0.0);

    // Fire and ignore — we only care about priming the KV cache
    let _ = llm.chat(&request).await;
    Ok(())
}

use crate::commands::llm_commands::{run_cancellable, GENERATION_CANCELLED};

/// Compact raw memory moments into character-voiced atomic statements via LLM,
/// split into what the character SAID and what they merely HEARD others say.
///
/// Uses Slot 2 with `cache_prompt: true` so the system rubric is cached per
/// character for the session. Returns an empty [`CompactedMemories`] on any
/// failure (graceful degradation).
///
/// With `request_id`, the call registers in the same cancel registry the
/// streaming path uses, so `cancel_generation` can abort it mid-flight.
/// Background compaction holds the GPU a reply needs — decode throughput is
/// flat across slots — and a 30s compaction that started while the player was
/// idle would otherwise halve the reply that arrives 5 seconds in. Dropping
/// the in-flight HTTP request stops llama-server's decode within one step;
/// slot 2's KV cache survives, so the re-run's prefill is mostly cached.
#[tauri::command]
pub async fn compact_memories(
    raw_moments: Vec<RawMoment>,
    beat_text: String,
    character_name: String,
    memory_stat: u8,
    player_message: String,
    request_id: Option<String>,
    current_story_id: Option<String>,
    player_display_name: Option<String>,
    llm_state: State<'_, LlmState>,
    app: AppHandle,
) -> Result<CompactedMemories, String> {
    use crate::llm::{ChatCompletionRequest, ChatMessage};

    // Gate: nothing to compact
    if raw_moments.is_empty() {
        return Ok(CompactedMemories::default());
    }

    // Get LLM client
    let client_guard = llm_state.client.lock().await;
    let llm = client_guard
        .as_ref()
        .ok_or_else(|| "No model loaded".to_string())?
        .clone();
    drop(client_guard);

    // One system prompt for every character (cached on slot 2); the memory
    // stat picks a fidelity block that rides the user message instead.
    let system_prompt = COMPACTION_SYSTEM;
    let fidelity = fidelity_for_memory_stat(memory_stat);

    // Build user prompt with full beat text (no truncation)
    let user_prompt = format_moments_for_compaction(
        &character_name,
        &beat_text,
        &player_message,
        &raw_moments,
        fidelity,
        current_story_id.as_deref().unwrap_or(""),
        player_display_name.as_deref(),
    );

    // Debug: log what we're sending to the compaction LLM
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "compact_memories",
            format!(
                "Compaction request: {} moments for {} (memory {}/10, slot 2)",
                raw_moments.len(),
                character_name,
                memory_stat
            ),
        )
        .with_details(serde_json::json!({
            "system_prompt_preview": &system_prompt[..system_prompt.len().min(200)],
            "user_prompt": &user_prompt[..user_prompt.len().min(800)],
            "user_prompt_length": user_prompt.len(),
            "character": character_name,
            "memory_stat": memory_stat,
        })),
    );

    let messages = vec![
        ChatMessage::system(system_prompt),
        ChatMessage::user(user_prompt.clone()),
    ];

    let mut request = ChatCompletionRequest::new(messages);
    request.id_slot = Some(2); // Pin to Slot 2 — dedicated compaction slot
    request.cache_prompt = Some(true); // Cache system rubric for reuse
    request.stop = Some(vec!["]}".to_string()]); // Stop right after JSON array closes
    request = request.with_temperature(0.3);
    // The two-channel shape as a grammar. Under it the reply closes its own
    // JSON, so the stop sequence (and the "]}" repair in
    // parse_compaction_response that undoes it) is not needed; without it
    // (switch off) the body is exactly the pre-grammar one.
    let (mut request, structured) = apply_structured_output(
        request,
        Some(compaction_format()),
        Some(COMPACTION_MAX_TOKENS),
        0,
        crate::fs::get_settings().llm.json_grammar,
    );
    if structured.applied {
        request.stop = None;
    }

    let moment_count = raw_moments.len();
    let start = std::time::Instant::now();
    let result = match request_id {
        Some(ref rid) => match run_cancellable(&llm_state, rid, llm.chat(&request)).await {
            Some(res) => res,
            None => {
                let _ = app.emit_transparency_log(
                    TransparencyLogEntry::new(
                        Category::Memory,
                        Severity::Safe,
                        "compact_memories",
                        format!(
                            "Compaction cancelled for {} after {:.1}s — a reply needs the GPU; work re-queued",
                            character_name,
                            start.elapsed().as_millis() as f64 / 1000.0
                        ),
                    )
                    .with_details(serde_json::json!({
                        "character": character_name,
                        "request_id": rid,
                    })),
                );
                return Err(GENERATION_CANCELLED.to_string());
            }
        },
        None => llm.chat(&request).await,
    };
    let duration_ms = start.elapsed().as_millis();

    match result {
        Ok(response) => {
            let raw = response.content().unwrap_or("").trim().to_string();
            let memories = parse_compaction_response(&raw);

            // An `unattributed` result means the model answered in the old
            // single-list shape or the JSON was salvaged — either way nobody
            // vouched for who those statements belong to. Surface it rather
            // than letting the split quietly degrade.
            if !memories.unattributed.is_empty() {
                let _ = app.emit_transparency_log(
                    TransparencyLogEntry::new(
                        Category::Llm,
                        Severity::Safe,
                        "compact_memories",
                        format!(
                            "Compaction for {} returned {} unattributed statement(s) — \
                             the model ignored the said/heard schema or the JSON needed \
                             salvaging; they render without an authorship claim",
                            character_name,
                            memories.unattributed.len()
                        ),
                    )
                    .with_details(serde_json::json!({
                        "raw_response": &raw[..raw.len().min(300)],
                        "character": character_name,
                        "memory_stat": memory_stat,
                        "duration_ms": duration_ms,
                        "unattributed_count": memories.unattributed.len(),
                    })),
                );
            }

            // Result entry lives under the Memory category so clicking [Mem]
            // in the pane shows the full recall → compaction story (the
            // request entry above stays Llm; neither drives a privacy lamp).
            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(
                    Category::Memory,
                    Severity::Safe,
                    "compact_memories",
                    format!(
                        "Memory compaction: {} moments → {} said / {} heard ({}ms, slot 2, memory {}/10)",
                        moment_count,
                        memories.said.len(),
                        memories.heard.len(),
                        duration_ms,
                        memory_stat
                    ),
                )
                .with_details(serde_json::json!({
                    "character": character_name,
                    "memory_stat": memory_stat,
                    "moment_count": moment_count,
                    "statement_count": memories.len(),
                    "said": memories.said,
                    "heard": memories.heard,
                    "unattributed": memories.unattributed,
                    // Belief channel: the name the player's own lines gave
                    // this character (null = no self-introduction in
                    // evidence). The frontend writes it as the
                    // player.known_as fact — that write logs separately.
                    "player_known_as": memories.player_known_as,
                    "raw_llm_response": &raw[..raw.len().min(500)],
                    "duration_ms": duration_ms,
                })),
            );

            Ok(memories)
        }
        Err(e) => {
            let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                Category::Llm,
                Severity::Safe,
                "compact_memories",
                format!(
                    "Memory compaction failed for {} (memory {}/10): {}",
                    character_name,
                    memory_stat,
                    &e[..e.len().min(100)]
                ),
            ));

            // Graceful degradation: return empty
            Ok(CompactedMemories::default())
        }
    }
}

/// Rank `texts` by semantic similarity to `query` with the local ONNX text
/// embedder (BGE-small). Returns one cosine-similarity score per text, in
/// input order. Embeddings are L2-normalized, so the dot product IS the
/// cosine. Text embeddings are cached for the session (captions repeat across
/// `# shot:` picks); the query embeds fresh every call.
///
/// Frontend consumer: the `# shot:` hint/dialogue matcher (`shotSelector.ts`),
/// which falls back to the slot-1 LLM ranker when this errors (e.g. the
/// embedding model isn't downloaded).
#[tauri::command]
pub async fn embed_rank(
    query: String,
    texts: Vec<String>,
    embed_state: State<'_, TextEmbedState>,
) -> Result<Vec<f32>, String> {
    use std::hash::{Hash, Hasher};

    if texts.is_empty() {
        return Ok(Vec::new());
    }

    let mut embedder = embed_state.embedder.lock().await;
    let query_vec = embedder.embed_query(&query)?;

    let mut cache = embed_state.adhoc_cache.lock().await;
    let mut scores = Vec::with_capacity(texts.len());
    for text in &texts {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        text.hash(&mut hasher);
        let key = hasher.finish();

        let text_vec = match cache.get(&key) {
            Some(v) => v.clone(),
            None => {
                let v = embedder.embed_document(text)?;
                cache.insert(key, v.clone());
                v
            }
        };
        let dot: f32 = query_vec.iter().zip(text_vec.iter()).map(|(a, b)| a * b).sum();
        scores.push(dot);
    }
    Ok(scores)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::frame::builder::FrameBuilder;

    #[test]
    fn story_memories_lists_only_stories_with_recorded_conversations() {
        let root = tempfile::tempdir().unwrap();
        let open_story = |id: &str| {
            let dir = root.path().join(id);
            std::fs::create_dir_all(&dir).unwrap();
            let mut mgr = SessionManager::open(&dir, id, &[]).unwrap();
            mgr.begin_session().unwrap();
            mgr
        };
        let say = |mgr: &mut SessionManager| {
            let frame = FrameBuilder::new(AgenticFrameKind::Utterance).payload(b"Hi").build();
            mgr.story_store().put_frame(frame).unwrap();
        };

        // Talked to, with a title; talked to, no .ink; opened only; never played.
        let mut coach = open_story("_coach");
        say(&mut coach);
        coach.end_session().unwrap();
        drop(coach);
        std::fs::write(root.path().join("_coach/_coach.ink"), "VAR _title = \"Workout\"\nHi\n").unwrap();
        let mut bare = open_story("bare");
        say(&mut bare);
        drop(bare);
        let mut opened = open_story("opened");
        opened.end_session().unwrap();
        drop(opened);
        std::fs::create_dir_all(root.path().join("unplayed")).unwrap();
        // A damaged log is listed, so it can be cleared.
        std::fs::create_dir_all(root.path().join("damaged/memories")).unwrap();
        std::fs::write(root.path().join("damaged/memories/story.mv2"), b"not a store").unwrap();
        // A log left at the story root by an earlier layout is not this
        // story's log: nothing to list, nothing to clear.
        std::fs::create_dir_all(root.path().join("old_layout")).unwrap();
        std::fs::write(root.path().join("old_layout/story.mv2"), b"left behind").unwrap();
        // A live session answers for its own log.
        let live = open_story("live");

        let ids = |open: &HashMap<PathBuf, bool>| -> Vec<(String, String)> {
            stories_with_records(root.path(), open)
                .into_iter()
                .map(|e| (e.story_id, e.title))
                .collect()
        };
        let pair = |a: &str, b: &str| (a.to_string(), b.to_string());
        let live_path = crate::modules::story_files::story_memory_path(&root.path().join("live"));
        assert_eq!(
            ids(&HashMap::from([(live_path.clone(), false)])),
            [pair("bare", "bare"), pair("damaged", "damaged"), pair("_coach", "Workout")]
        );
        assert!(ids(&HashMap::from([(live_path.clone(), true)])).contains(&pair("live", "live")));

        // A log in use is refused by the clear guard; a closed one is not.
        assert_eq!(mv2_is_busy(&live_path), Ok(true));
        drop(live);
        assert_eq!(mv2_is_busy(&live_path), Ok(false));
    }

    #[test]
    fn recall_viewer_reads_an_own_store_as_its_owner() {
        use crate::memory::frame::OWN_STORE_VIEWER;
        // A character searching its own store reads as the owner…
        assert_eq!(recall_viewer("sarah_baker_base", Some("sarah_baker_base")), Some(OWN_STORE_VIEWER));
        // …the story store keeps the per-id witness check…
        assert_eq!(recall_viewer("story", Some("sarah_baker_base")), Some("sarah_baker_base"));
        // …and so does reading someone else's store, or no character at all.
        assert_eq!(recall_viewer("viktor", Some("sarah_baker_base")), Some("sarah_baker_base"));
        assert_eq!(recall_viewer("viktor", None), None);
    }

    #[test]
    fn summary_tier_boundaries() {
        assert_eq!(summary_tier(0).0, "exactly one sentence");
        assert_eq!(summary_tier(6).0, "exactly one sentence");
        assert_eq!(summary_tier(7).0, "2-3 sentences");
        assert_eq!(summary_tier(20).0, "2-3 sentences");
        assert_eq!(summary_tier(21).0, "one short paragraph (4-6 sentences)");
        assert_eq!(summary_tier(50).0, "one short paragraph (4-6 sentences)");
        assert_eq!(summary_tier(51).0, "up to two paragraphs");
        // Token gates ascend with the tiers.
        assert!(summary_tier(0).1 < summary_tier(7).1);
        assert!(summary_tier(7).1 < summary_tier(21).1);
        assert!(summary_tier(21).1 < summary_tier(51).1);
    }

    #[test]
    fn cap_transcript_keeps_head_and_tail() {
        let short = "hello";
        assert_eq!(cap_transcript_middle(short, 100), "hello");

        let long = "a".repeat(600) + "MIDDLE" + &"z".repeat(600);
        let capped = cap_transcript_middle(&long, 200);
        assert!(capped.len() < long.len());
        assert!(capped.starts_with("aaa"));
        assert!(capped.ends_with("zzz"));
        assert!(capped.contains("[... middle of session trimmed ...]"));
        assert!(!capped.contains("MIDDLE"));
    }

    #[test]
    fn session_transcript_formats_and_counts() {
        use crate::memory::DialogueFrame;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("transcript.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store
            .put_dialogue(
                DialogueFrame::PlayerInput {
                    text: "I hope I get to meet your family one day".to_string(),
                    input_mode: "text".to_string(),
                    addressee: None,
                },
                &["sarah", "player"],
            )
            .unwrap();
        store
            .put_dialogue(
                DialogueFrame::Exact {
                    speaker: "sarah".to_string(),
                    text: "Maybe you will.".to_string(),
                    beat: None,
                    internal: None,
                    expression: None,
                    addressee: None,
                },
                &["sarah", "player"],
            )
            .unwrap();
        let event = FrameBuilder::new(AgenticFrameKind::MemoryEvent)
            .payload(b"The player defeated the warden.")
            .search_text("The player defeated the warden.")
            .witnessed_by(&["sarah", "player"])
            .build();
        store.put_frame(event).unwrap();
        // A fact frame must NOT enter the transcript.
        store
            .set_fact("world", "weather", FactValue::Text("rainy".to_string()))
            .unwrap();

        // A clicked story button: a decision, not a sentence.
        store
            .put_dialogue(
                DialogueFrame::PlayerInput {
                    text: "Return to hub".to_string(),
                    input_mode: "choice".to_string(),
                    addressee: Some("sarah".to_string()),
                },
                &["sarah", "player"],
            )
            .unwrap();

        let (transcript, dialogue_count, event_count) = format_session_transcript(&mut store, 0);
        assert_eq!(dialogue_count, 3);
        assert_eq!(event_count, 1);
        assert!(transcript.contains("Player: I hope I get to meet your family one day"));
        assert!(transcript.contains("sarah: Maybe you will."));
        assert!(transcript.contains("[Memory event] The player defeated the warden."));
        assert!(!transcript.contains("rainy"));
        // The button reads back as an action, never as speech.
        assert!(transcript.contains("Player chose: Return to hub"));
        assert!(!transcript.contains("Player: Return to hub"));

        // since_ts in the future excludes everything.
        let (empty, d, e) = format_session_transcript(&mut store, i64::MAX);
        assert!(empty.is_empty());
        assert_eq!(d + e, 0);
    }

    #[test]
    fn build_moments_admits_salient_frames_with_labels() {
        use crate::memory::DialogueFrame;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("moments.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        // Frame 0: dialogue; frame 1: salient event; frame 2: a fact (must
        // never enter a moment window).
        store
            .put_dialogue(
                DialogueFrame::Exact {
                    speaker: "sarah".to_string(),
                    text: "New York Knicks!".to_string(),
                    beat: None,
                    internal: None,
                    expression: None,
                    addressee: None,
                },
                &["sarah", "player"],
            )
            .unwrap();
        let event = FrameBuilder::new(AgenticFrameKind::MemoryEvent)
            .payload(b"The player slayed the dragon.")
            .search_text("The player slayed the dragon.")
            .witnessed_by(&["sarah", "player"])
            .build();
        store.put_frame(event).unwrap();
        store
            .set_fact("world", "dragon", FactValue::Text("dead".to_string()))
            .unwrap();

        // Anchor on the event frame (id 1) with a window that spans all three.
        let mut hits: HashMap<u64, f32> = HashMap::new();
        hits.insert(1, 0.9);
        let merged = merge_hit_ranges(&hits, 5, store.frame_count() as u64);
        let moments = build_moments_from_ranges(
            &mut store,
            &merged,
            &hits,
            Some("sarah"),
            None,
            None,
            None,
            "story_x",
        );

        assert_eq!(moments.len(), 1);
        let kinds: Vec<&str> = moments[0].frames.iter().map(|f| f.kind.as_str()).collect();
        assert_eq!(kinds, vec!["utterance", "event"]); // fact excluded
        let event_frame = &moments[0].frames[1];
        assert_eq!(event_frame.speaker.as_deref(), Some("[Memory event]"));
        assert_eq!(event_frame.text, "The player slayed the dragon.");
        // The dialogue rides along with the salient anchor.
        assert_eq!(moments[0].frames[0].text, "New York Knicks!");
    }

    /// A clicked story button is a decision, not a sentence: the moment
    /// builder carries its input mode out of the payload, and the compaction
    /// prompt labels it `Player chose` (no addressee — nothing was said to
    /// anyone). A typed line keeps `Player (to …)`.
    #[test]
    fn choice_frames_render_as_actions_in_compaction() {
        use crate::memory::DialogueFrame;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("choices.mv2");
        let mut store = MemoryStore::create(&path).unwrap();
        for (text, mode) in [("Where were you last night?", "keyboard"), ("Return to hub", "choice")] {
            store
                .put_dialogue(
                    DialogueFrame::PlayerInput {
                        text: text.to_string(),
                        input_mode: mode.to_string(),
                        addressee: Some("Sarah".to_string()),
                    },
                    &["sarah", "player"],
                )
                .unwrap();
        }

        let mut hits: HashMap<u64, f32> = HashMap::new();
        hits.insert(0, 0.9);
        let merged = merge_hit_ranges(&hits, 5, store.frame_count() as u64);
        let moments = build_moments_from_ranges(
            &mut store, &merged, &hits, Some("sarah"), None, None, None, "story_x",
        );
        assert_eq!(moments.len(), 1);
        let modes: Vec<Option<&str>> =
            moments[0].frames.iter().map(|f| f.input_mode.as_deref()).collect();
        assert_eq!(modes, vec![Some("keyboard"), Some("choice")]);

        assert_eq!(compaction_speaker_label(&moments[0].frames[0], "Sarah"), "Player (to you)");
        assert_eq!(compaction_speaker_label(&moments[0].frames[1], "Sarah"), "Player chose");

        let prompt = format_moments_for_compaction(
            "Sarah", "greet the player", "", &moments, "Recall plainly.", "story_x", None,
        );
        assert!(prompt.contains("Player (to you): Where were you last night?"));
        assert!(prompt.contains("Player chose: Return to hub"));
        assert!(!prompt.contains("Player (to you): Return to hub"));
        // The usage rule rides along only when a choice is present.
        assert!(prompt.contains("decisions they made, not words they spoke"));
        let spoken_only = vec![RawMoment {
            frames: vec![moments[0].frames[0].clone()],
            relevance: 0.9,
            center_timestamp: moments[0].center_timestamp,
        }];
        let plain = format_moments_for_compaction(
            "Sarah", "greet the player", "", &spoken_only, "Recall plainly.", "story_x", None,
        );
        assert!(!plain.contains("Player chose"));

        // A moment that reached us without the field (an older caller, a
        // synthetic moment) still reads as speech — never demoted on a guess.
        let legacy: MomentFrame =
            serde_json::from_str(r#"{"speaker":null,"text":"hi","beat":null,"internal":null,"expression":null,"timestamp":1,"kind":"input"}"#)
                .unwrap();
        assert_eq!(legacy.input_mode, None);
        assert_eq!(compaction_speaker_label(&legacy, "Sarah"), "Player");
    }

    /// The pane row names every store a line reached, and a witness that was
    /// skipped or whose write failed is never silent.
    #[test]
    fn store_dialogue_log_names_stores_and_surfaces_misses() {
        let witnesses = vec!["player".to_string(), "sarah".to_string(), "viktor".to_string()];

        let clean = store_dialogue_log(
            7,
            &witnesses,
            &WitnessRouting { written: vec!["sarah".into(), "viktor".into()], ..Default::default() },
        );
        assert_eq!(clean.severity, Severity::Safe);
        assert_eq!(clean.message, "Stored dialogue frame (id=7, +2 character stores)");
        assert_eq!(clean.details["stores"], serde_json::json!(["story", "sarah", "viktor"]));
        assert_eq!(clean.details["witnesses"], serde_json::json!(["player", "sarah", "viktor"]));

        let missed = store_dialogue_log(
            8,
            &witnesses,
            &WitnessRouting {
                written: vec!["sarah".into()],
                no_store: vec!["viktor".into()],
                failed: vec![],
            },
        );
        assert_eq!(missed.severity, Severity::Warning);
        assert!(missed.message.contains("no open memory store for: viktor"));
        assert_eq!(missed.details["no_store"], serde_json::json!(["viktor"]));

        let failed = store_dialogue_log(
            9,
            &witnesses,
            &WitnessRouting {
                written: vec![],
                no_store: vec![],
                failed: vec![("sarah".into(), "disk full".into())],
            },
        );
        assert_eq!(failed.severity, Severity::Warning);
        assert!(failed.message.contains("WRITE FAILED for: sarah"));
        assert_eq!(failed.details["failed"][0]["error"], "disk full");
    }

    /// Outcomes gate to their own story; unstamped legacy gates out; every
    /// other kind passes untouched. One rule, two enforcement sites
    /// (salient channel + moment builder).
    #[test]
    fn outcome_same_story_gate() {
        let outcome = Some("agentic:memory:outcome");
        assert!(outcome_belongs_to_story(outcome, Some("story_p"), "story_p"));
        assert!(!outcome_belongs_to_story(outcome, Some("story_q"), "story_p"));
        assert!(!outcome_belongs_to_story(outcome, None, "story_p"));
        for kind in [Some("agentic:memory:event"), Some("agentic:memory:summary"), Some("agentic:dialogue:utterance"), None] {
            assert!(outcome_belongs_to_story(kind, Some("story_q"), "story_p"), "{kind:?}");
            assert!(outcome_belongs_to_story(kind, None, "story_p"), "{kind:?}");
        }
    }

    /// The moment builder drops foreign-story outcomes and stamps story_id
    /// onto the frames it admits — the render-time "another adventure"
    /// label depends on it.
    #[test]
    fn build_moments_gates_foreign_outcomes_and_carries_story_id() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("gate.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        store.set_ambient_story_id("story_p");
        let own = FrameBuilder::new(AgenticFrameKind::SessionOutcome)
            .payload(b"o1")
            .search_text("The player left this adventure partway through.")
            .build();
        store.put_frame(own).unwrap();
        store.set_ambient_story_id("story_q");
        let foreign = FrameBuilder::new(AgenticFrameKind::SessionOutcome)
            .payload(b"o2")
            .search_text("The player completed this adventure.")
            .build();
        store.put_frame(foreign).unwrap();

        let mut hits: HashMap<u64, f32> = HashMap::new();
        hits.insert(0, 0.9);
        hits.insert(1, 0.8);
        let merged = merge_hit_ranges(&hits, 5, store.frame_count() as u64);
        let moments = build_moments_from_ranges(
            &mut store, &merged, &hits, None, None, None, None, "story_p",
        );

        let texts: Vec<&str> = moments
            .iter()
            .flat_map(|m| m.frames.iter())
            .map(|f| f.text.as_str())
            .collect();
        assert_eq!(
            texts,
            vec!["The player left this adventure partway through."],
            "foreign-story outcome must not surface"
        );
        assert_eq!(
            moments[0].frames[0].story_id.as_deref(),
            Some("story_p"),
            "story_id stamp rides into the MomentFrame"
        );
    }

    /// The spontaneous-recall recency floor holds through window expansion:
    /// an out-of-window neighbor must not re-enter around an in-window hit.
    /// (The index-time floor in `index_store_cached` needs a live embedder;
    /// this guards the second enforcement site, same as the scope filter.)
    #[test]
    fn build_moments_honors_the_recency_floor() {
        use crate::memory::DialogueFrame;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("floor.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        let say = |store: &mut MemoryStore, text: &str| {
            store
                .put_dialogue(
                    DialogueFrame::Exact {
                        speaker: "sarah".to_string(),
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
        say(&mut store, "ancient line");
        say(&mut store, "recent line");
        // Frames get wall-clock timestamps; rewrite them via the floor value
        // instead: pick a floor between the two by patching the query, not
        // the store — anchor the RECENT frame and set the floor above the
        // ancient frame's timestamp (they share a second in tests, so use
        // frame ids: floor > ts means both dropped; floor <= ts keeps both).
        let ts = store.frames()[0].timestamp;

        let mut hits: HashMap<u64, f32> = HashMap::new();
        hits.insert(1, 0.9);
        let merged = merge_hit_ranges(&hits, 5, store.frame_count() as u64);

        // Floor above every frame: nothing survives, even the hit itself.
        let none = build_moments_from_ranges(
            &mut store, &merged, &hits, Some("sarah"), None, None,
            Some(ts + 10), "story_x",
        );
        assert!(none.is_empty());

        // Floor at/below the frames: everything survives.
        let all = build_moments_from_ranges(
            &mut store, &merged, &hits, Some("sarah"), None, None,
            Some(ts), "story_x",
        );
        assert_eq!(all[0].frames.len(), 2);
    }

    /// Build a `MomentFrame` for prompt tests. A helper, not a literal, so a
    /// new field doesn't break every test in this module.
    fn mf(speaker: Option<&str>, text: &str, kind: &str, timestamp: i64) -> MomentFrame {
        MomentFrame {
            speaker: speaker.map(String::from),
            text: text.to_string(),
            beat: None,
            internal: None,
            expression: None,
            timestamp,
            kind: kind.to_string(),
            addressee: None,
            story_id: None,
            input_mode: None,
        }
    }

    fn moment_of(frames: Vec<MomentFrame>) -> RawMoment {
        RawMoment {
            center_timestamp: frames[0].timestamp,
            relevance: 1.0,
            frames,
        }
    }

    #[test]
    fn salient_logs_include_full_memory_text_with_kind_and_audit_ids() {
        let text = "The player asked to remember purple cows — not blue ones.\nKeep the exact words, even when the memory exceeds a short preview.";
        for kind in ["event", "outcome", "summary"] {
            let entries = [TimelineInfo {
                frame_id: 17,
                timestamp: 100,
                kind: Some(format!("agentic:memory:{kind}")),
                search_text: Some(text.into()),
                speaker: None,
                story_id: None,
            }];
            let log = salient_frames_log("test_trainer", &entries);
            assert!(log.message.contains(&format!("[{kind}] {text}")));
            assert_eq!(log.details["memories"][0]["text"], text);
            assert_eq!(log.details["memories"][0]["frame_id"], 17);
            assert_eq!(log.details["disk"], "read");
            assert_eq!(log.severity, Severity::Safe);
        }
    }

    #[test]
    fn salient_context_logs_preserve_text_order_and_speaker_attribution() {
        let mut dialogue = mf(Some("Sarah"), "You kept your promise.", "utterance", 101);
        dialogue.addressee = Some("Player".into());
        let moments = [moment_of(vec![
            mf(None, "The player returned the book.", "event", 100),
            dialogue,
            mf(None, "Of course.", "input", 102),
            mf(None, "The room falls quiet.", "narration", 103),
        ])];
        let log = salient_moments_log("test_trainer", &[17, 19, 20], 2, &moments);
        assert!(log.message.ends_with("[Memory event] The player returned the book.\n[Sarah (to Player)] You kept your promise.\n[Player] Of course.\n[Narration] The room falls quiet."));
        assert_eq!(log.details["moments"][0]["frames"][1]["text"], "You kept your promise.");
        assert_eq!(log.details["frame_ids"], serde_json::json!([17, 19, 20]));
        assert_eq!(log.details["context_radius"], 2);
        assert_eq!(log.severity, Severity::Safe);
    }

    #[test]
    fn empty_salient_logs_do_not_invent_memory_text() {
        let fetched = salient_frames_log("test_trainer", &[]);
        assert_eq!(fetched.message, "No salient memories found in test_trainer");
        assert_eq!(fetched.details["memories"], serde_json::json!([]));
        let expanded = salient_moments_log("test_trainer", &[17], 2, &[]);
        assert_eq!(expanded.message, "No memory context found in test_trainer");
        assert_eq!(expanded.details["moments"], serde_json::json!([]));
    }

    #[test]
    fn compaction_prompt_flags_salient_lines_only_when_present() {
        let dialogue_frame = mf(Some("sarah"), "New York Knicks!", "utterance", 100);
        let event_frame = mf(
            Some("[Memory event]"),
            "The player asked you to remember purple cows.",
            "event",
            101,
        );
        let moment = |frames: Vec<MomentFrame>| moment_of(frames);

        let hint = "deliberately recorded memories";

        let plain = format_moments_for_compaction(
            "Sarah",
            "greet them",
            "",
            &[moment(vec![dialogue_frame.clone()])],
            FIDELITY_SHARP,
            "story_x",
            None,
        );
        assert!(!plain.contains(hint), "hint must not appear without salient frames");

        let with_salient = format_moments_for_compaction(
            "Sarah",
            "greet them",
            "",
            &[moment(vec![dialogue_frame, event_frame])],
            FIDELITY_SHARP,
            "story_x",
            None,
        );
        assert!(with_salient.contains(hint), "hint must appear with salient frames");
        assert!(with_salient.contains("[Memory event]: The player asked you to remember purple cows."));
    }

    /// Slot 2 holds ONE KV state. If the system prompt varied by memory stat,
    /// a cast with mixed stats would re-prefill it on every compaction and
    /// `warm_compaction_slot` could only ever prime one tier. The fidelity
    /// rules have to travel in the (uncacheable) user message instead.
    #[test]
    fn compaction_system_prompt_is_identical_for_every_memory_stat() {
        let fidelities: Vec<&str> = (1..=10).map(fidelity_for_memory_stat).collect();

        // Every tier is represented, and neighbours within a tier agree.
        assert_eq!(fidelity_for_memory_stat(1), fidelity_for_memory_stat(2));
        assert_eq!(fidelity_for_memory_stat(9), fidelity_for_memory_stat(10));
        assert_eq!(
            fidelities.iter().collect::<std::collections::HashSet<_>>().len(),
            5,
            "expected exactly five distinct fidelity tiers"
        );

        // The fidelity text must NOT leak into the cached system prompt.
        for fidelity in &fidelities {
            assert!(
                !COMPACTION_SYSTEM.contains(*fidelity),
                "fidelity rules belong in the user message, not the cached system prompt"
            );
        }
        assert!(COMPACTION_SYSTEM.contains("RECALL FIDELITY"),
            "the system prompt must still point at the fidelity block");

        // ...and it must reach the model, at the very top of the user message.
        let moments = [moment_of(vec![mf(
            Some("sarah"),
            "New York Knicks!",
            "utterance",
            100,
        )])];
        for stat in 1..=10u8 {
            let prompt = format_moments_for_compaction(
                "Sarah",
                "greet them",
                "",
                &moments,
                fidelity_for_memory_stat(stat),
                "story_x",
            None,
        );
            assert!(prompt.starts_with(fidelity_for_memory_stat(stat)), "stat {stat}");
        }
    }

    #[test]
    fn merge_hit_ranges_merges_overlaps() {
        let mut hits: HashMap<u64, f32> = HashMap::new();
        hits.insert(10, 0.9);
        hits.insert(12, 0.7); // within radius of 10 → merges
        hits.insert(40, 0.5); // far away → separate range
        let merged = merge_hit_ranges(&hits, 5, 100);
        assert_eq!(merged.len(), 2);
        let first = merged.iter().find(|r| r.0 == 5).unwrap();
        assert_eq!(first.1, 17);
        assert_eq!(first.2, 0.9); // best score wins
        assert!(merged.iter().any(|r| r.0 == 35 && r.1 == 45));
    }

    // --- Self / other attribution -------------------------------------------
    // Character stores are witness-scoped: a busy scene leaves other people's
    // lines in every present character's .mv2. These guard the boundary that
    // keeps a character from speaking someone else's memory as their own.

    #[test]
    fn compaction_prompt_labels_self_player_and_third_party() {
        let mut player_line = mf(None, "Who runs the card game?", "input", 100);
        player_line.addressee = Some("Sergeant Briggs".to_string());
        let frames = vec![
            mf(Some("Control"), "Voice match confirmed.", "utterance", 99),
            player_line,
            mf(Some("Sergeant Briggs"), "Ask Vasquez, not me.", "utterance", 101),
        ];
        let prompt = format_moments_for_compaction(
            "Control",
            "debrief",
            "",
            &[moment_of(frames)],
            FIDELITY_SHARP,
            "story_x",
            None,
        );

        assert!(prompt.contains("You: Voice match confirmed."));
        assert!(prompt.contains("Player (to Sergeant Briggs): Who runs the card game?"));
        assert!(prompt.contains("Sergeant Briggs: Ask Vasquez, not me."));
        // The character's own line must never carry their name — that is what
        // let the model narrate someone else's line in the first person.
        assert!(!prompt.contains("Control: Voice match confirmed."));
    }

    #[test]
    fn compaction_self_match_is_case_insensitive() {
        // The write path stores display names; slot resolution can differ in
        // case. A case-sensitive compare would label the character's OWN line
        // as a third party's.
        let prompt = format_moments_for_compaction(
            "Sarah",
            "greet them",
            "",
            &[moment_of(vec![mf(Some("sarah"), "Hey again.", "utterance", 100)])],
            FIDELITY_SHARP,
            "story_x",
            None,
        );
        assert!(prompt.contains("You: Hey again."));
    }

    #[test]
    fn compaction_addressee_to_self_and_to_player_render_differently() {
        let mut to_self = mf(Some("Marcus"), "Watch him.", "utterance", 100);
        to_self.addressee = Some("Control".to_string());
        let mut to_player = mf(Some("Marcus"), "Get lost.", "utterance", 101);
        to_player.addressee = Some("player".to_string());
        let prompt = format_moments_for_compaction(
            "Control",
            "debrief",
            "",
            &[moment_of(vec![to_self, to_player])],
            FIDELITY_SHARP,
            "story_x",
            None,
        );
        assert!(prompt.contains("Marcus (to you): Watch him."));
        // The player addressee renders EXPLICITLY in the compaction evidence
        // stream (unlike the hot-context renderer, where it stays implicit).
        // It is the stored ground truth that contradicts a misspoken
        // vocative — hiding it is how "You: ...no small feat, Sarah." once
        // rekeyed a character's memory of the player to the wrong name.
        assert!(prompt.contains("Marcus (to the player): Get lost."));
    }

    /// Cross-story moments are labeled "another adventure" at render time —
    /// derived from story_id vs the CURRENT story, never baked into stored
    /// text — and the usage rule appears only when such a moment exists.
    /// Unstamped frames and an empty current id fail toward same-story.
    #[test]
    fn compaction_prompt_labels_other_adventures() {
        let mut here = mf(Some("Sarah"), "Hey again.", "utterance", 100);
        here.story_id = Some("story_p".to_string());
        let mut elsewhere = mf(Some("Sarah"), "You fought the alien.", "utterance", 200);
        elsewhere.story_id = Some("story_q".to_string());

        let prompt = format_moments_for_compaction(
            "Sarah",
            "greet them",
            "",
            &[moment_of(vec![here.clone()]), moment_of(vec![elsewhere.clone()])],
            FIDELITY_SHARP,
            "story_p",
            None,
        );
        assert!(prompt.contains("--- Memory 1 ("));
        assert!(!prompt.contains("Memory 1 (") || !prompt[..prompt.find("--- Memory 2").unwrap()].contains("another adventure"),
            "same-story moment must not be labeled");
        assert!(prompt.contains(", another adventure) ---"));
        assert!(prompt.contains("In another adventure, ..."));

        // Same frames, no current story id → labeling disabled entirely.
        let unlabeled = format_moments_for_compaction(
            "Sarah",
            "greet them",
            "",
            &[moment_of(vec![here]), moment_of(vec![elsewhere])],
            FIDELITY_SHARP,
            "",
            None,
        );
        assert!(!unlabeled.contains("another adventure"));

        // Unstamped legacy frames read as same-story.
        let legacy = format_moments_for_compaction(
            "Sarah",
            "greet them",
            "",
            &[moment_of(vec![mf(Some("Sarah"), "Old line.", "utterance", 50)])],
            FIDELITY_SHARP,
            "story_p",
            None,
        );
        assert!(!legacy.contains("another adventure"));
    }

    /// The participants line is ALWAYS present and lists provable presence:
    /// speakers, addressees (someone addressed was there even if silent),
    /// and unconditionally the player. Names that only occur INSIDE spoken
    /// text never appear in it.
    #[test]
    fn compaction_participants_line_lists_provable_presence_only() {
        let mut addressed_only = mf(Some("Control"), "Take notes, Briggs.", "utterance", 100);
        addressed_only.addressee = Some("Sergeant Briggs".to_string());
        let vocative = mf(
            Some("Control"),
            "Nice to meet you, Esmeralda.",
            "utterance",
            101,
        );
        let prompt = format_moments_for_compaction(
            "Control",
            "debrief",
            "",
            &[moment_of(vec![addressed_only, vocative])],
            FIDELITY_SHARP,
            "story_x",
            None,
        );
        assert!(
            prompt.contains("People present in these memories: you, the player, Sergeant Briggs."),
            "addressee-only presence must be listed; got:\n{prompt}"
        );
        let participants_line = prompt
            .lines()
            .find(|l| l.starts_with("People present"))
            .unwrap();
        assert!(
            !participants_line.contains("Esmeralda"),
            "a name inside a spoken line must never enter the participants list"
        );

        // Salient-only moments still get the line — just you and the player.
        let salient_only = format_moments_for_compaction(
            "Control",
            "debrief",
            "",
            &[moment_of(vec![mf(None, "The player left this adventure partway through.", "outcome", 100)])],
            FIDELITY_SHARP,
            "story_x",
            None,
        );
        assert!(salient_only.contains("People present in these memories: you, the player."));
    }

    /// THE Vale regression. A story's `_direction` leaked a name; the
    /// character spoke it as a vocative at the player; compaction — with the
    /// player addressee rendered invisibly and no participants line —
    /// promoted it into "who the player is" ("You told Sarah..."), which
    /// hardened cross-story within minutes. The prompt must now carry both
    /// pieces of stored ground truth that contradict the vocative.
    #[test]
    fn compaction_prompt_contradicts_misnamed_vocative_with_ground_truth() {
        let mut poisoned = mf(
            Some("Detective Vale"),
            "Eight years on this block is no small feat, Sarah.",
            "utterance",
            100,
        );
        poisoned.addressee = Some("player".to_string());
        let prompt = format_moments_for_compaction(
            "Detective Vale",
            "You are seeing this person again.",
            "",
            &[moment_of(vec![poisoned])],
            FIDELITY_SHARP,
            "memory_test",
            None,
        );

        // Ground truth #1: the line is visibly spoken TO the player.
        assert!(prompt
            .contains("You (to the player): Eight years on this block is no small feat, Sarah."));
        // Ground truth #2: the participants line says who was actually there.
        assert!(prompt.contains("People present in these memories: you, the player."));
        // And the vocative never becomes a participant.
        assert!(!prompt.contains("the player, Sarah"));
    }

    #[test]
    fn compaction_third_party_hint_only_when_others_present() {
        let hint = "you did NOT say the lines";
        let alone = format_moments_for_compaction(
            "Sarah",
            "greet them",
            "",
            &[moment_of(vec![mf(Some("Sarah"), "Hey.", "utterance", 100)])],
            FIDELITY_SHARP,
            "story_x",
            None,
        );
        assert!(!alone.contains(hint), "single-character stories pay nothing");

        let crowded = format_moments_for_compaction(
            "Sarah",
            "greet them",
            "",
            &[moment_of(vec![
                mf(Some("Sarah"), "Hey.", "utterance", 100),
                mf(Some("Briggs"), "Move along.", "utterance", 101),
            ])],
            FIDELITY_SHARP,
            "story_x",
            None,
        );
        assert!(crowded.contains(hint));
        assert!(crowded.contains("Briggs"), "the hint names who was overheard");
    }

    #[test]
    fn compaction_system_prompt_defines_three_roles_and_two_channels() {
        for needle in [
            "\"You:\"",
            "\"Player:\"",
            "Any other name",
            "\"said\"",
            "\"heard\"",
            "TOTAL across both channels",
        ] {
            assert!(
                COMPACTION_SYSTEM.contains(needle),
                "COMPACTION_SYSTEM lost its self/other contract: missing {needle}"
            );
        }
    }

    /// The grammars offered on the two Rust-side helper calls describe the
    /// shapes their parsers read: compaction's two channels (+ optional
    /// belief field, declared first), and exactly three search phrases.
    #[test]
    fn helper_response_formats_match_their_parsers() {
        let compaction = compaction_format();
        assert_eq!(compaction["type"], "json_schema");
        let schema = &compaction["json_schema"]["schema"];
        assert_eq!(schema["type"], "object");
        assert_eq!(schema["additionalProperties"], false);
        let keys: Vec<&str> = schema["properties"]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert!(keys.contains(&"player_known_as") && keys.contains(&"said") && keys.contains(&"heard"));
        assert_eq!(schema["required"], serde_json::json!(["said", "heard"]));
        assert_eq!(schema["properties"]["said"]["type"], "array");

        let terms = search_terms_format();
        let schema = &terms["json_schema"]["schema"];
        assert_eq!(schema["type"], "array");
        assert_eq!(schema["minItems"], 3);
        assert_eq!(schema["maxItems"], 3);
    }

    /// Under the grammar the compaction reply closes its own JSON, so the
    /// stop sequence goes; with the switch off the body is the pre-grammar one.
    #[test]
    fn compaction_stop_sequence_only_without_the_grammar() {
        use crate::llm::structured::apply_structured_output;
        use crate::llm::{ChatCompletionRequest, ChatMessage};
        let base = || {
            let mut r = ChatCompletionRequest::new(vec![ChatMessage::user("x")]);
            r.stop = Some(vec!["]}".to_string()]);
            r
        };
        let (mut on, s) = apply_structured_output(base(), Some(compaction_format()), Some(320), 0, true);
        assert!(s.applied);
        if s.applied {
            on.stop = None;
        }
        assert!(on.stop.is_none() && on.response_format.is_some());

        let (off, s) = apply_structured_output(base(), Some(compaction_format()), Some(320), 0, false);
        assert!(!s.applied);
        assert_eq!(off.stop, Some(vec!["]}".to_string()]));
        assert!(off.response_format.is_none());
        assert_eq!(off.max_tokens, Some(320));
    }

    #[test]
    fn compaction_response_parses_two_channels() {
        let parsed = parse_compaction_response(
            r#"{"said": ["You warned him."], "heard": ["You heard Briggs snap."]}"#,
        );
        assert_eq!(parsed.said, vec!["You warned him."]);
        assert_eq!(parsed.heard, vec!["You heard Briggs snap."]);
        assert!(parsed.unattributed.is_empty());
    }

    #[test]
    fn compaction_response_parses_pretty_printed_json_without_repair() {
        // A complete but pretty-printed object ends in "]\n}". Appending "]}"
        // first (as this used to) turns valid JSON into garbage and drops the
        // whole turn into salvage.
        let parsed = parse_compaction_response("{\n  \"said\": [\n    \"You warned him.\"\n  ]\n}");
        assert_eq!(parsed.said, vec!["You warned him."]);
        assert!(parsed.unattributed.is_empty(), "must not fall through to salvage");
    }

    #[test]
    fn compaction_response_repairs_output_truncated_by_the_stop_sequence() {
        // The `stop: ["]}"]` sequence eats the closing brackets, leaving output
        // that ends on a string boundary. Both channels survive the repair —
        // `#[serde(default)]` covers the key the model never got to.
        let parsed = parse_compaction_response("{\"said\": [\"One thing.\", \"Another thing.\"");
        assert_eq!(parsed.said, vec!["One thing.", "Another thing."]);
        assert!(parsed.unattributed.is_empty(), "repairable output must keep its channel");
    }

    #[test]
    fn compaction_response_salvages_output_truncated_mid_statement() {
        // Hitting COMPACTION_MAX_TOKENS can cut inside a string, which no
        // bracket repair can fix. Complete statements are still salvaged —
        // but with no channel, so they claim no authorship.
        let parsed = parse_compaction_response(r#"{"said": ["One thing.", "Another thi"#);
        assert!(parsed.said.is_empty());
        assert_eq!(parsed.unattributed, vec!["One thing."]);
    }

    #[test]
    fn compaction_response_routes_legacy_single_list_to_unattributed() {
        // The model ignored the schema, so nobody vouched for who these
        // belong to. Folding them into `said` would recreate the bug.
        let parsed = parse_compaction_response(r#"{"memories": ["Something happened."]}"#);
        assert!(parsed.said.is_empty());
        assert!(parsed.heard.is_empty());
        assert_eq!(parsed.unattributed, vec!["Something happened."]);
    }

    #[test]
    fn compaction_response_strips_code_fences() {
        let parsed = parse_compaction_response("```json\n{\"said\": [\"Fenced.\"]}\n```");
        assert_eq!(parsed.said, vec!["Fenced."]);
    }

    #[test]
    fn salvage_skips_channel_key_names() {
        // Without this the schema's own keys become memory statements.
        let salvaged = salvage_partial_memories(r#"{"said": ["real one"], "heard": ["also real", "cut"#);
        assert_eq!(salvaged, vec!["real one", "also real"]);
    }

    #[test]
    fn compaction_response_parses_the_belief_channel() {
        // Field-first shape (the contract — the stop sequence eats anything
        // after the arrays).
        let parsed = parse_compaction_response(
            r#"{"player_known_as": "James", "said": ["The player introduced themselves as James."], "heard": []}"#,
        );
        assert_eq!(parsed.player_known_as.as_deref(), Some("James"));
        assert_eq!(parsed.said, vec!["The player introduced themselves as James."]);

        // Absent (the no-evidence case) and blank both mean "no belief".
        let absent = parse_compaction_response(r#"{"said": ["A thing."], "heard": []}"#);
        assert!(absent.player_known_as.is_none());
        let blank = parse_compaction_response(r#"{"player_known_as": "  ", "said": [], "heard": []}"#);
        assert!(blank.player_known_as.is_none());

        // Stop-sequence truncation with the field first still parses whole.
        let truncated = parse_compaction_response(
            r#"{"player_known_as": "Nova", "said": ["One thing.""#,
        );
        assert_eq!(truncated.player_known_as.as_deref(), Some("Nova"));
        assert_eq!(truncated.said, vec!["One thing."]);
    }

    #[test]
    fn salvage_skips_the_belief_key_and_its_value() {
        // A response cut inside a later string must not turn the bare name
        // into an unattributed "memory".
        let salvaged = salvage_partial_memories(
            r#"{"player_known_as": "James", "said": ["real one", "cut mid-str"#,
        );
        assert_eq!(salvaged, vec!["real one"]);
    }

    /// The field order in the JSON contract is load-bearing: the stop
    /// sequence `"]}"` fires when the last array closes the object, so a
    /// scalar written AFTER the arrays would be eaten with it. The rubric
    /// must keep asking for the belief field FIRST.
    #[test]
    fn compaction_contract_puts_the_belief_field_first() {
        let contract_pos = COMPACTION_SYSTEM
            .find("{\"player_known_as\": \"...\", \"said\"")
            .expect("belief-first JSON contract missing from COMPACTION_SYSTEM");
        assert!(contract_pos > 0);
        assert!(
            COMPACTION_SYSTEM.contains("A name YOU or anyone else used when"),
            "the evidence rule must ride the rubric"
        );
    }

    #[test]
    fn self_anchor_admits_own_lines_input_to_self_and_salient_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_self_anchor.mv2");
        let mut store = MemoryStore::create(&path).unwrap();

        // 0: Control's own line. 1: Briggs's line (overheard over the wire).
        // 2: player input addressed to Briggs. 3: player input addressed to
        // Control. 4: legacy player input, no addressee. 5: a memory event.
        let utterance = |speaker: &str, text: &str| DialogueFrame::Exact {
            speaker: speaker.to_string(),
            text: text.to_string(),
            beat: None,
            internal: None,
            expression: None,
            addressee: None,
        };
        let input = |text: &str, addressee: Option<&str>| DialogueFrame::PlayerInput {
            text: text.to_string(),
            input_mode: "keyboard".to_string(),
            addressee: addressee.map(String::from),
        };
        let witnesses = ["control", "briggs", "player"];
        for frame in [
            utterance("Control", "Voice match confirmed."),
            utterance("Sergeant Briggs", "Sit down, kid."),
            input("Who runs this block?", Some("Sergeant Briggs")),
            input("Anything on the wire?", Some("Control")),
            input("Hello?", None),
        ] {
            store.put_dialogue(frame, &witnesses).unwrap();
        }
        store
            .put_frame(
                FrameBuilder::new(AgenticFrameKind::MemoryEvent)
                    .payload(b"The wire went dark for nine minutes.")
                    .search_text("The wire went dark for nine minutes.")
                    .witnessed_by(&witnesses)
                    .build(),
            )
            .unwrap();

        let admitted: Vec<u64> = (0..store.frame_count() as u64)
            .filter(|id| {
                store
                    .frame_by_id(*id)
                    .map_or(false, |f| frame_is_self_anchor(f, "Control"))
            })
            .collect();
        assert_eq!(
            admitted,
            vec![0, 3, 4, 5],
            "own line, input to self, legacy input, and salient — never Briggs's line \
             or input addressed to Briggs"
        );
    }

    /// A store written while no memory model was installed: three spoken
    /// lines and no sidecar. Closed, then reopened as a later session would,
    /// with the file's bytes as they were on disk in between (an open store
    /// holds a lock, so they can't be read while it is open).
    fn store_written_without_a_model(dir: &Path) -> (MemoryStore, Vec<u8>) {
        let mut store = MemoryStore::create(dir.join("late.mv2")).unwrap();
        for text in [
            "The warden keeps the spare key under the blue flowerpot.",
            "I had soup for lunch again.",
            "My sister is arriving on the night train from Lisbon.",
        ] {
            store
                .put_dialogue(
                    DialogueFrame::PlayerInput {
                        text: text.to_string(),
                        input_mode: "text".to_string(),
                        addressee: None,
                    },
                    &["sarah", "player"],
                )
                .unwrap();
        }
        store.flush().unwrap();
        let path = store.path().to_path_buf();
        drop(store);
        let before = std::fs::read(&path).unwrap();
        (MemoryStore::open(&path).unwrap(), before)
    }

    /// The store's bytes on disk after closing it.
    fn bytes_after_closing(store: MemoryStore) -> Vec<u8> {
        let path = store.path().to_path_buf();
        drop(store);
        std::fs::read(path).unwrap()
    }

    /// The mechanism behind "the model arrived later": frames with no vector
    /// are all reported as owed, become searchable once a vector exists, and
    /// the memories themselves (`.mv2`) are never rewritten. Synthetic
    /// vectors, so this runs without the model.
    #[test]
    fn frames_written_without_vectors_are_owed_then_searchable() {
        let dir = tempfile::tempdir().unwrap();
        let (store, before) = store_written_without_a_model(dir.path());

        let mut cache = EmbeddingCache::new();
        let mask = recall_mask(&store, None, &mut cache, None, None, None);
        assert_eq!(mask.eligible_count, 3);
        assert_eq!(mask.uncached.len(), 3, "every frame still owes a vector");

        for (i, (fid, hash, _)) in mask.uncached.iter().enumerate() {
            let mut v = vec![0.0f32; 4];
            v[i] = 1.0;
            cache.insert(*fid, *hash, v);
        }
        let mask = recall_mask(&store, None, &mut cache, None, None, None);
        assert!(mask.uncached.is_empty());
        let hits = cache.search_masked(&[1.0, 0.0, 0.0, 0.0], 1, &mask.eligible);
        assert_eq!(hits.first().map(|h| h.0), Some(0), "the earliest frame is found");

        assert_eq!(bytes_after_closing(store), before, ".mv2 must not change");
    }

    /// End to end with the real model: memories written while the model was
    /// missing are recalled once it is there, and no player file is rewritten.
    /// Needs the model: in `../models`, or in the folder named by
    /// `AGENTIC_STORY_MODELS`. Skips otherwise.
    #[test]
    fn memories_written_before_the_model_arrived_are_recalled() {
        let models = std::env::var_os("AGENTIC_STORY_MODELS")
            .map(PathBuf::from)
            .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../models"));
        let model = models.join(crate::fs::model_registry::TEXT_EMBEDDING_MODEL_PATH);
        let tokenizer = models.join(crate::fs::model_registry::TEXT_EMBEDDING_TOKENIZER_PATH);
        if !model.exists() || !tokenizer.exists() {
            eprintln!("memories_written_before_the_model_arrived_are_recalled: SKIPPED (no model)");
            return;
        }

        let dir = tempfile::tempdir().unwrap();
        let (store, before) = store_written_without_a_model(dir.path());
        let sidecar = embedding_cache_path(store.path());
        let mut cache = EmbeddingCache::new();

        // No model: recall fails, and nothing is written.
        let mut missing = TextEmbedder::new(dir.path().join("none.onnx"), dir.path().join("none.json"));
        let err = prepare_recall(&store, None, &mut missing, &mut cache, None, None, None)
            .err()
            .expect("recall must fail without the model");
        assert!(err.starts_with("MODEL_MISSING:text_embedding:"), "{err}");
        assert!(!sidecar.exists(), "no sidecar without a model");
        assert!(cache.is_empty());

        // The model arrives: the same call indexes what was written earlier.
        let mut embedder = TextEmbedder::new(model, tokenizer);
        let mask = prepare_recall(&store, None, &mut embedder, &mut cache, None, None, None).unwrap();
        assert!(mask.uncached.len() == 3 && cache.len() == 3);
        assert!(sidecar.exists(), "the vectors are saved beside the store");
        let query = embedder.embed_text("where is the key hidden").unwrap();
        let hits = cache.search_masked(&query, 1, &mask.eligible);
        assert_eq!(hits.first().map(|h| h.0), Some(0), "the earlier memory is recalled");

        assert_eq!(bytes_after_closing(store), before, ".mv2 must not change");
    }

    /// Background indexing works through what is owed a step at a time, and
    /// an index left by the older layout or by another model is rebuilt from
    /// the store's text with the reason reported. Needs the model, like the
    /// test above.
    #[test]
    fn background_indexing_goes_in_steps_and_rebuilds_an_old_index() {
        let models = std::env::var_os("AGENTIC_STORY_MODELS")
            .map(PathBuf::from)
            .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../models"));
        let model = models.join(crate::fs::model_registry::TEXT_EMBEDDING_MODEL_PATH);
        let tokenizer = models.join(crate::fs::model_registry::TEXT_EMBEDDING_TOKENIZER_PATH);
        if !model.exists() || !tokenizer.exists() {
            eprintln!("background_indexing_goes_in_steps_and_rebuilds_an_old_index: SKIPPED (no model)");
            return;
        }

        let dir = tempfile::tempdir().unwrap();
        let total = BACKLOG_CHUNK * 2 + 4;
        let mut store = MemoryStore::create(dir.path().join("backlog.mv2")).unwrap();
        for i in 0..total {
            store
                .put_dialogue(
                    DialogueFrame::PlayerInput {
                        text: format!("Note {i}: the lighthouse lamp was lit at {i} o'clock."),
                        input_mode: "text".to_string(),
                        addressee: None,
                    },
                    &["sarah", "player"],
                )
                .unwrap();
        }
        store.flush().unwrap();
        let sidecar = embedding_cache_path(store.path());

        // An index in the older layout sits beside the store.
        let mut old = b"EMB1".to_vec();
        old.extend(0u32.to_le_bytes());
        std::fs::write(&sidecar, &old).unwrap();

        let mut embedder = TextEmbedder::new(model.clone(), tokenizer.clone());
        let mut cache = EmbeddingCache::load_from_file(&sidecar).unwrap();
        let (done, owed, why) = index_backlog_step(&store, &mut embedder, &mut cache).unwrap();
        assert_eq!((done, owed), (BACKLOG_CHUNK, total - BACKLOG_CHUNK));
        assert!(why.is_some_and(|w| w.contains("older layout")));
        let (done, owed, why) = index_backlog_step(&store, &mut embedder, &mut cache).unwrap();
        assert_eq!((done, owed, why), (BACKLOG_CHUNK, 4, None));
        assert_eq!(index_backlog_step(&store, &mut embedder, &mut cache).unwrap(), (4, 0, None));
        assert_eq!(index_backlog_step(&store, &mut embedder, &mut cache).unwrap(), (0, 0, None));

        // What is on disk is the new layout, names the model, and is reused.
        let mut reloaded = EmbeddingCache::load_from_file(&sidecar).unwrap();
        assert_eq!(reloaded.len(), total);
        assert_eq!(reloaded.producer().map(|p| p.model.as_str()), Some(crate::memory::text_embed::BGE_SMALL_ID));
        assert_eq!(index_backlog_step(&store, &mut embedder, &mut reloaded).unwrap(), (0, 0, None));

        // The same files described differently are another model: rebuilt.
        let other = crate::memory::text_embed::EmbedModelSpec {
            id: "described-differently".into(),
            document_prefix: "passage: ".into(),
            ..crate::memory::text_embed::EmbedModelSpec::bge_small()
        };
        let mut swapped = TextEmbedder::with_spec(model, tokenizer, other);
        let (done, owed, why) = index_backlog_step(&store, &mut swapped, &mut reloaded).unwrap();
        assert_eq!((done, owed), (BACKLOG_CHUNK, total - BACKLOG_CHUNK));
        assert!(why.is_some_and(|w| w.contains(crate::memory::text_embed::BGE_SMALL_ID)));
    }
}
