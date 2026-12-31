//! Tauri commands for media analysis (CLIP search + VLM descriptions).
//!
//! All analysis operations flow through these commands:
//! - CLIP model loading and status
//! - Media index building and searching
//! - VLM server management and analysis pipeline
//! - Sidecar scanning and model listing

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;

use crate::analysis::clip::{ClipModel, ClipStatus};
use crate::analysis::media_index::{
    build_pending, discover_images, BatchEvent, BuildOptions, MediaIndex, MediaIndexSet,
    MediaIndexStatus, MediaSearchResult, OpenReport,
};
use crate::analysis::models::ModelInfo;
use crate::analysis::pipeline::{self, AnalysisEvent, AnalysisProgress, CancelHandle, SidecarScan};
use crate::analysis::{format, vlm};
use crate::fs::get_paths;
use crate::llm::{LlamaServer, ServerConfig};
use crate::transparency::{Category, Severity, TransparencyEmitter, TransparencyLogEntry};

use super::llm_commands::LlmState;
use super::memory_commands::TextEmbedState;
use crate::analysis::image_files::details_path;
use crate::analysis::image_vectors_file::{vectors_path, VECTORS_FILENAME};
use crate::analysis::media_index::{build_text_rows, CarryOver, DiscoveredImage, IndexModels};
use tauri::Manager;

/// Global state for the analysis system.
pub struct AnalysisState {
    /// The loaded CLIP model, shared by reference: a build clones the `Arc`
    /// and releases this lock at once, so `search_media` never waits on
    /// image inference (the model's own session mutexes serialise the ONNX
    /// calls; text encoding uses the textual session).
    pub clip: Arc<Mutex<Option<Arc<ClipModel>>>>,
    pub indices: Arc<Mutex<MediaIndexSet>>,
    /// Cancel flag of the CLIP build in progress (replaced per build).
    pub clip_index_cancel: Arc<std::sync::Mutex<Arc<AtomicBool>>>,
    /// Bumped per `build_media_index`; a build whose generation is stale
    /// stops publishing.
    pub clip_build_generation: Arc<AtomicU64>,
    pub clip_build_running: Arc<AtomicBool>,
    pub vlm_active: Arc<AtomicBool>,
    pub vlm_progress: Arc<Mutex<AnalysisProgress>>,
    /// Cancel handle of the VLM run in progress: a flag checked between
    /// images plus a notify that interrupts the request in flight. Replaced
    /// per run so an old cancel never leaks into the next one.
    pub vlm_cancel: Arc<std::sync::Mutex<CancelHandle>>,
    /// Cancel flag for model downloads
    pub download_cancel: Arc<AtomicBool>,
    /// Whether a download is currently active
    pub download_active: Arc<AtomicBool>,
}

impl Default for AnalysisState {
    fn default() -> Self {
        Self {
            clip: Arc::new(Mutex::new(None)),
            indices: Arc::new(Mutex::new(MediaIndexSet::new())),
            clip_index_cancel: Arc::new(std::sync::Mutex::new(Arc::new(AtomicBool::new(false)))),
            clip_build_generation: Arc::new(AtomicU64::new(0)),
            clip_build_running: Arc::new(AtomicBool::new(false)),
            vlm_active: Arc::new(AtomicBool::new(false)),
            vlm_progress: Arc::new(Mutex::new(AnalysisProgress::default())),
            vlm_cancel: Arc::new(std::sync::Mutex::new(CancelHandle::new())),
            download_cancel: Arc::new(AtomicBool::new(false)),
            download_active: Arc::new(AtomicBool::new(false)),
        }
    }
}

impl AnalysisState {
    /// Clone the loaded model handle, or the "not loaded" error.
    async fn clip_handle(&self) -> Result<Arc<ClipModel>, String> {
        self.clip
            .lock()
            .await
            .as_ref()
            .cloned()
            .ok_or_else(|| "CLIP model not loaded".to_string())
    }
}

// ─── CLIP Commands ──────────────────────────────────────────────────────

/// Load the CLIP ONNX model for image/text embedding (CPU provider on every OS).
#[tauri::command]
pub async fn load_clip_model(
    app: AppHandle,
    state: State<'_, AnalysisState>,
    model_dir: Option<String>,
) -> Result<ClipStatus, String> {
    let paths = get_paths();

    // Resolve model directory
    let model_dir = match model_dir {
        Some(ref dir) => {
            let p = PathBuf::from(dir);
            if p.is_absolute() {
                p
            } else {
                paths.models.join(dir)
            }
        }
        None => {
            // Default: the CLIP dir from the resolved registry (code defaults <-
            // models.yml), matching what the downloader fetched.
            let clip_path = crate::fs::resolve_models().clip.path;
            let p = PathBuf::from(&clip_path);
            if p.is_absolute() {
                p
            } else {
                paths.models.join(clip_path)
            }
        }
    };

    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::Media,
        Severity::Safe,
        "load_clip_model",
        format!("Loading CLIP from {} (CPU)", model_dir.display()),
    ));

    // Load model (blocking CPU work, run in spawn_blocking)
    let model_dir_clone = model_dir.clone();
    let clip = tokio::task::spawn_blocking(move || ClipModel::load(&model_dir_clone))
        .await
        .map_err(|e| format!("Task failed: {}", e))??;

    let status = ClipStatus {
        loaded: true,
        model_dir: Some(model_dir.display().to_string()),
        embedding_dim: clip.embedding_dim(),
    };

    // Store model
    {
        let mut clip_lock = state.clip.lock().await;
        *clip_lock = Some(Arc::new(clip));
    }

    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::Media,
        Severity::Safe,
        "load_clip_model",
        format!("CLIP loaded: {}D embeddings", status.embedding_dim),
    ));

    let _ = app.emit("clip_status_changed", &status);

    Ok(status)
}

/// Get current CLIP model status.
#[tauri::command]
pub async fn get_clip_status(state: State<'_, AnalysisState>) -> Result<ClipStatus, String> {
    let clip = state.clip.lock().await;
    match &*clip {
        Some(model) => Ok(ClipStatus {
            loaded: true,
            model_dir: Some(model.model_dir().display().to_string()),
            embedding_dim: model.embedding_dim(),
        }),
        None => Ok(ClipStatus {
            loaded: false,
            model_dir: None,
            embedding_dim: 0,
        }),
    }
}

// ─── Index Commands ─────────────────────────────────────────────────────

/// Progress of the background CLIP build, one event per batch landed.
#[derive(Debug, Clone, Serialize)]
pub struct ClipIndexProgress {
    pub folder: String,
    pub done: u32,
    pub total: u32,
    pub failed: u32,
    pub current_file: String,
}

/// Emitted once when a build finishes (or is cancelled).
#[derive(Debug, Clone, Serialize)]
pub struct ClipIndexComplete {
    pub folders: u32,
    pub indexed: u32,
    pub failed: u32,
    pub cancelled: bool,
    pub elapsed_ms: u128,
}

/// Minimum spacing of the Transparency progress rows during a build; the
/// pane holds 500 entries and rebuilds on each, so never one per image.
const PROGRESS_ROW_SECS: u64 = 5;
/// Per-file "can't decode" warning rows per folder per run; the rest are in
/// the folder summary's failed count.
const CLIP_WARN_ROW_CAP: usize = 10;

/// One folder prepared for a build: its index (live rows published) and the
/// photos still to embed.
struct PreparedFolder {
    index: Arc<RwLock<MediaIndex>>,
    pending: Vec<DiscoveredImage>,
    report: OpenReport,
    live: usize,
    /// Images matched to the folder's vectors by content (new here, or with
    /// new file times), so the model didn't run for them.
    recognised: usize,
    unreadable: Vec<String>,
    /// What a retired `.clip_index.bin` gave.
    carried: Result<Option<CarryOver>, String>,
    compacted: Option<crate::analysis::media_index::CompactReport>,
}

/// Open + reconcile one folder (no embedding). Runs on a blocking thread.
fn prepare_folder(folder: &Path, models: IndexModels) -> PreparedFolder {
    let (mut index, report) = MediaIndex::open(folder, details_path(get_paths(), folder), models);
    let mut found = index.reconcile(&discover_images(folder));
    let carried = if report.refused.is_some() {
        // Nothing can be stored, so running the model would be wasted work
        // on every launch.
        found.pending.clear();
        Ok(None)
    } else {
        index.carry_over(&mut found.pending)
    };
    // Unreadable images (a share dropping out) would look unused.
    let compacted = if found.unreadable.is_empty() && index.needs_compaction() {
        match index.compact() {
            Ok(r) => Some(r),
            Err(e) => {
                log::warn!("[CLIP] compaction of {} failed: {e}", folder.display());
                None
            }
        }
    } else {
        None
    };
    let live = index.len();
    PreparedFolder {
        index: Arc::new(RwLock::new(index)),
        pending: found.pending,
        report,
        live,
        recognised: found.recognised,
        unreadable: found.unreadable,
        carried,
        compacted,
    }
}

/// The models rows are stored under and searched with.
async fn index_models(app: &AppHandle, clip: &ClipModel) -> IndexModels {
    let embedder = app.state::<TextEmbedState>();
    let embedder = embedder.embedder.lock().await;
    IndexModels {
        dimension: clip.embedding_dim() as u32,
        image: clip.model_signature(),
        text: embedder.model_signature(),
        text_dimension: embedder.dimension() as u32,
    }
}

/// Turn a folder's open report into Transparency rows (Rule 5): anything lost
/// or refused is a warning; reuse, carry-over and cleanup are informational.
fn emit_open_report(app: &AppHandle, prepared: &PreparedFolder) {
    let r = &prepared.report;
    let emit = |severity: Severity, message: String, details: serde_json::Value| {
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(Category::Media, severity, "build_media_index", message).with_details(details),
        );
    };
    let vectors = vectors_path(Path::new(&r.folder)).display().to_string();
    if let Some(message) = &r.refused {
        emit(
            Severity::Warning,
            format!("[CLIP] Image search is off for {}: {message}", r.folder),
            json!({ "disk_operation": "read", "path": vectors, "reason": message }),
        );
    }
    if let Some(aside) = &r.set_aside {
        emit(
            Severity::Warning,
            format!(
                "[CLIP] Can't use the image vectors in {}: {}. Kept as {}; images are indexed again",
                r.folder, aside.reason, aside.kept_as
            ),
            json!({ "disk_operation": "rename", "path": vectors, "kept_as": aside.kept_as, "reason": aside.reason }),
        );
    }
    if r.truncated_bytes > 0 || !r.gaps.is_empty() {
        emit(
            Severity::Warning,
            format!(
                "[CLIP] Recovered the image vectors of {}: {} byte(s) of torn tail dropped, {} unreadable row(s) skipped; affected images are indexed again",
                r.folder, r.truncated_bytes, r.gaps.len()
            ),
            json!({ "disk_operation": "truncate", "file": VECTORS_FILENAME, "derived": true, "report": r }),
        );
    }
    if !prepared.unreadable.is_empty() {
        emit(
            Severity::Warning,
            format!("[CLIP] Can't read {} image(s) in {}", prepared.unreadable.len(), r.folder),
            json!({ "folder": r.folder, "files": prepared.unreadable.iter().take(CLIP_WARN_ROW_CAP).collect::<Vec<_>>() }),
        );
    }
    if prepared.recognised > 0 {
        emit(
            Severity::Info,
            format!("[CLIP] {}: used the folder's own vectors for {} image(s), no indexing needed", r.folder, prepared.recognised),
            json!({ "disk_operation": "read", "path": vectors, "images": prepared.recognised }),
        );
    }
    // `path` is the evidence the pane colors on: removing the retired cache
    // shows yellow (nothing lost), not red (data loss).
    let old_index = crate::analysis::clip_index_file::index_path(Path::new(&r.folder)).display().to_string();
    match &prepared.carried {
        Ok(None) => {}
        Ok(Some(c)) => emit(
            Severity::Info,
            format!(
                "[CLIP] Moved {} image and {} caption vector(s) of {} into {VECTORS_FILENAME} and removed the old .clip_index.bin",
                c.images, c.captions, r.folder
            ),
            json!({ "disk_operation": "delete", "path": old_index, "derived": true, "images": c.images, "captions": c.captions }),
        ),
        Err(e) => emit(
            Severity::Warning,
            format!("[CLIP] Couldn't move the old image index of {}: {e}", r.folder),
            json!({ "path": old_index, "reason": e }),
        ),
    }
    if let Some(c) = &prepared.compacted {
        emit(
            Severity::Info,
            format!("[CLIP] Cleaned up the image vectors of {}: {} → {} rows", r.folder, c.rows_before, c.rows_after),
            json!({ "disk_operation": "compact", "file": VECTORS_FILENAME, "derived": true, "rows_before": c.rows_before, "rows_after": c.rows_after, "bytes": c.bytes }),
        );
    }
}

/// Embed every prepared folder's pending photos, batch by batch, publishing
/// progress. Runs on a blocking thread; stops when `cancel` is set or the
/// build generation moves on.
fn run_clip_build(
    app: AppHandle,
    clip: Arc<ClipModel>,
    folders: &[PreparedFolder],
    cancel: Arc<AtomicBool>,
) -> ClipIndexComplete {
    let started = Instant::now();
    let opts = BuildOptions { cancel: cancel.clone(), ..Default::default() };
    let mut indexed = 0u32;
    let mut failed = 0u32;
    let mut cancelled = false;
    for prepared in folders {
        if prepared.pending.is_empty() || cancel.load(Ordering::Relaxed) {
            continue;
        }
        let folder = prepared.report.folder.clone();
        let total = prepared.pending.len();
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(
                Category::Media,
                Severity::Safe,
                "build_media_index",
                format!("[CLIP] Indexing {folder}: {} photo(s) already indexed, {total} to embed", prepared.live),
            )
            .with_details(json!({ "folder": folder, "live": prepared.live, "pending": total })),
        );
        let mut last_row = Instant::now();
        let mut bytes_since_row = 0u64;
        let mut warned_rows = 0usize;
        let app_for_sink = app.clone();
        let folder_for_sink = folder.clone();
        let sink = |e: &BatchEvent| {
            let _ = app_for_sink.emit(
                "clip_index_progress",
                ClipIndexProgress {
                    folder: folder_for_sink.clone(),
                    done: e.done as u32,
                    total: e.total as u32,
                    failed: e.failed as u32,
                    current_file: e.current_file.clone(),
                },
            );
            // First-time failures only (decode errors): one yellow row per
            // file, on the attempt, so the user can replace or remove it.
            for (rel, reason) in &e.new_failures {
                warned_rows += 1;
                if warned_rows > CLIP_WARN_ROW_CAP {
                    break;
                }
                let mut message = format!("Can't decode {rel}, skipped. Replace or remove the file.");
                if warned_rows == CLIP_WARN_ROW_CAP {
                    message.push_str(" — further failures in this run are counted in the summary");
                }
                let _ = app_for_sink.emit_transparency_log(
                    TransparencyLogEntry::new(Category::Media, Severity::Warning, "build_media_index", message)
                        .with_details(json!({ "folder": folder_for_sink, "file": rel, "reason": reason, "reason_kind": "undecodable" })),
                );
            }
            bytes_since_row += e.bytes_appended;
            if last_row.elapsed().as_secs() >= PROGRESS_ROW_SECS {
                let _ = app_for_sink.emit_transparency_log(
                    TransparencyLogEntry::new(
                        Category::Media,
                        Severity::Safe,
                        "build_media_index",
                        format!("[CLIP] {folder_for_sink}: {}/{} embedded", e.done, e.total),
                    )
                    .with_details(json!({ "disk_operation": "append", "file": VECTORS_FILENAME, "derived": true, "bytes": bytes_since_row, "done": e.done, "total": e.total, "failed": e.failed })),
                );
                last_row = Instant::now();
                bytes_since_row = 0;
            }
        };
        match build_pending(&prepared.index, &clip, prepared.pending.clone(), &opts, sink) {
            Ok(report) => {
                indexed += report.embedded as u32;
                failed += report.failed as u32;
                cancelled |= report.cancelled;
                let _ = app.emit_transparency_log(
                    TransparencyLogEntry::new(
                        Category::Media,
                        Severity::Safe,
                        "build_media_index",
                        format!(
                            "[CLIP] {folder}: {} embedded, {} failed{} ({} batches, {:.1} MB appended)",
                            report.embedded,
                            report.failed,
                            if report.cancelled { ", cancelled" } else { "" },
                            report.batches,
                            report.bytes_appended as f64 / 1e6
                        ),
                    )
                    .with_details(json!({ "disk_operation": "append", "file": VECTORS_FILENAME, "derived": true, "folder": folder, "rows": report.embedded + report.failed, "bytes": report.bytes_appended, "chunks": report.batches, "cancelled": report.cancelled })),
                );
            }
            Err(e) => {
                let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                    Category::Media,
                    Severity::Warning,
                    "build_media_index",
                    format!("[CLIP] Indexing {folder} stopped: {e}"),
                ));
            }
        }
    }
    let complete = ClipIndexComplete {
        folders: folders.len() as u32,
        indexed,
        failed,
        cancelled,
        elapsed_ms: started.elapsed().as_millis(),
    };
    let _ = app.emit("clip_index_complete", &complete);
    complete
}

/// Hybrid retrieval's text pass (always on — there is no setting): embed the
/// description of every indexed photo whose sidecar is new or changed,
/// appended to the same `image_vectors.bin`. Runs on the
/// blocking pool after the CLIP rows, with the same cancel.
fn run_text_pass(app: &AppHandle, folders: &[PreparedFolder], cancel: &AtomicBool) {
    let targets: Vec<(String, Arc<RwLock<MediaIndex>>)> = folders
        .iter()
        .map(|p| (p.report.folder.clone(), p.index.clone()))
        .collect();
    let _ = embed_descriptions(app, &targets, cancel);
}

/// Totals of one description-embedding pass across folders.
#[derive(Debug, Clone, Default, Serialize)]
pub struct DescriptionIndexReport {
    /// Live (searchable) photos across the folders.
    pub photos: usize,
    /// Of those, photos whose description vector is now present.
    pub with_description_vectors: usize,
    pub embedded_now: usize,
    pub without_description: usize,
    pub failed: usize,
}

/// Embed the description of every indexed photo whose sidecar is new or
/// changed (hash differs), folder by folder, with one Transparency row per
/// folder that did work. Shared by the hybrid text pass and the debug A/B.
fn embed_descriptions(
    app: &AppHandle,
    targets: &[(String, Arc<RwLock<MediaIndex>>)],
    cancel: &AtomicBool,
) -> DescriptionIndexReport {
    let mut total = DescriptionIndexReport::default();
    let text_state = app.state::<TextEmbedState>();
    let mut embedder = text_state.embedder.blocking_lock();
    let mut embed = |text: &str| embedder.embed_document(text);
    for (folder, index) in targets {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let folder = folder.clone();
        let started = Instant::now();
        let result = build_text_rows(index, &mut embed, cancel, 64);
        if let Ok(guard) = index.read() {
            total.photos += guard.len();
            total.with_description_vectors += guard.text_rows();
        }
        match result {
            Ok(r) => {
                total.embedded_now += r.embedded;
                total.without_description += r.without_sidecar;
                total.failed += r.failed;
                if r.embedded > 0 || r.failed > 0 || r.cancelled {
                    let _ = app.emit_transparency_log(
                        TransparencyLogEntry::new(
                            Category::Media,
                            if r.failed > 0 { Severity::Warning } else { Severity::Safe },
                            "build_media_index",
                            format!(
                                "[Hybrid] {folder}: {} description(s) embedded, {} unchanged, {} without sidecar, {} failed{} in {:.1} s",
                                r.embedded,
                                r.unchanged,
                                r.without_sidecar,
                                r.failed,
                                if r.cancelled { ", cancelled" } else { "" },
                                started.elapsed().as_secs_f64()
                            ),
                        )
                        .with_details(json!({ "disk_operation": "append", "file": VECTORS_FILENAME, "derived": true, "folder": folder, "rows": r.embedded, "bytes": r.bytes_appended, "unchanged": r.unchanged, "without_sidecar": r.without_sidecar, "failed": r.failed, "cancelled": r.cancelled })),
                    );
                }
            }
            Err(e) => {
                let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                    Category::Media,
                    Severity::Warning,
                    "build_media_index",
                    format!("[Hybrid] {folder}: description pass stopped: {e}"),
                ));
            }
        }
    }
    total
}

/// One labelled query in a Media Search Tester label set (dev tooling for
/// the retrieval bake-offs).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchLabelQuery {
    pub query: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub negative: Option<String>,
    /// Photos marked correct (content-root-relative paths).
    pub correct: Vec<String>,
    /// Every photo the labeller was shown (the union pool). A photo outside
    /// it is unjudged, not wrong.
    pub pool: Vec<String>,
}

/// A label set: `userdata/search_eval/<name>.json`. Never committed — it
/// names the player's photos.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchLabelSet {
    pub version: u32,
    /// Folder prefixes (content-root-relative) the queries were run in.
    pub scope: Vec<String>,
    pub queries: Vec<SearchLabelQuery>,
}

fn search_labels_path(name: &str) -> Result<PathBuf, String> {
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')) {
        return Err(format!("Label set name {name:?} must be [A-Za-z0-9_.-]"));
    }
    Ok(get_paths().userdata.join("search_eval").join(format!("{name}.json")))
}

/// Content-root-relative when the path lies under it (the harness joins the
/// project root back on), otherwise unchanged.
fn content_relative(path: &str) -> String {
    match Path::new(path).strip_prefix(&get_paths().content_root) {
        Ok(rel) => rel.to_string_lossy().replace('\\', "/"),
        Err(_) => path.to_string(),
    }
}

/// DEBUG BUILDS ONLY — the Media Search Tester's label mode: the union of
/// the CLIP top-`pool` and the description top-`pool` for `query` inside
/// `folderPrefixes`, each with its rank on both sides, so a human can mark
/// the correct photos. No `media_not`, no fusion, no LLM.
#[tauri::command]
pub async fn debug_label_pool(
    app: AppHandle,
    state: State<'_, AnalysisState>,
    text_state: State<'_, TextEmbedState>,
    query: String,
    folder_prefixes: Option<Vec<String>>,
    pool: Option<u32>,
) -> Result<Vec<MediaSearchResult>, String> {
    if !cfg!(debug_assertions) {
        return Err("debug_label_pool is only available in development builds".to_string());
    }
    let clip = state.clip_handle().await?;
    let pool = pool.unwrap_or(50) as usize;
    let prefixes = folder_prefixes.unwrap_or_default();
    let text_query = text_state.embedder.lock().await.embed_query(&query)?;
    let indices = state.indices.lock().await;
    let results = indices.label_pool(&clip, &query, &text_query, &prefixes, pool)?;
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Media,
            Severity::Safe,
            "debug_label_pool",
            format!("[Label] pool for '{query}': {} photos (CLIP top {pool} ∪ description top {pool})", results.len()),
        )
        .with_details(json!({ "query": query, "folder_prefixes": prefixes, "pool": pool, "candidates": results.len() })),
    );
    Ok(results)
}

/// DEBUG BUILDS ONLY — read a label set (`None` when it does not exist yet).
#[tauri::command]
pub async fn debug_read_search_labels(app: AppHandle, name: String) -> Result<Option<SearchLabelSet>, String> {
    if !cfg!(debug_assertions) {
        return Err("debug_read_search_labels is only available in development builds".to_string());
    }
    let path = search_labels_path(&name)?;
    if !path.exists() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    let set: SearchLabelSet =
        serde_json::from_str(&text).map_err(|e| format!("{} is not a label set: {e}", path.display()))?;
    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::DiskRead,
        Severity::Safe,
        "debug_read_search_labels",
        format!("[Label] read {} ({} queries)", path.display(), set.queries.len()),
    ));
    Ok(Some(set))
}

/// DEBUG BUILDS ONLY — write a label set atomically. Photo and scope paths
/// are stored content-root-relative. Returns the file path.
#[tauri::command]
pub async fn debug_write_search_labels(app: AppHandle, name: String, set: SearchLabelSet) -> Result<String, String> {
    if !cfg!(debug_assertions) {
        return Err("debug_write_search_labels is only available in development builds".to_string());
    }
    let path = search_labels_path(&name)?;
    let set = SearchLabelSet {
        version: 1,
        scope: set.scope.iter().map(|p| content_relative(p)).collect(),
        queries: set
            .queries
            .into_iter()
            .map(|q| SearchLabelQuery {
                correct: q.correct.iter().map(|p| content_relative(p)).collect(),
                pool: q.pool.iter().map(|p| content_relative(p)).collect(),
                ..q
            })
            .collect(),
    };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
    }
    let text = serde_json::to_string_pretty(&set).map_err(|e| e.to_string())?;
    crate::fs::write_atomic_str(&path, &text).map_err(|e| format!("Cannot write {}: {e}", path.display()))?;
    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::DiskWrite,
        Severity::Safe,
        "debug_write_search_labels",
        format!("[Label] wrote {} ({} queries)", path.display(), set.queries.len()),
    ));
    Ok(path.display().to_string())
}

/// DEBUG BUILDS ONLY — for the Media Search Tester's hybrid A/B. Embeds the
/// descriptions of every photo in the currently loaded indices right now
/// (without waiting for the background text pass), so a hybrid search can be
/// compared with plain image search on the same index. Not part of the shipped surface:
/// release builds refuse it.
#[tauri::command]
pub async fn debug_prepare_hybrid_index(
    app: AppHandle,
    state: State<'_, AnalysisState>,
) -> Result<DescriptionIndexReport, String> {
    if !cfg!(debug_assertions) {
        return Err("debug_prepare_hybrid_index is only available in development builds".to_string());
    }
    let targets = state.indices.lock().await.entries();
    if targets.is_empty() {
        return Err("No media index is loaded — index a story first".to_string());
    }
    let app_for_task = app.clone();
    let report = tokio::task::spawn_blocking(move || {
        let never = AtomicBool::new(false);
        embed_descriptions(&app_for_task, &targets, &never)
    })
    .await
    .map_err(|e| format!("Description pass failed: {e}"))?;
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Media,
            Severity::Safe,
            "debug_prepare_hybrid_index",
            format!(
                "[Hybrid A/B] {} of {} photos have description vectors ({} embedded now, {} without a description)",
                report.with_description_vectors, report.photos, report.embedded_now, report.without_description
            ),
        )
        .with_details(json!(report)),
    );
    Ok(report)
}

/// Build (or resume) the CLIP indices for a story folder (the whole story —
/// `discover_images` skips its `characters/` cast) and its loaded character
/// folders (a story-owned cast member is indexed from its own root here).
///
/// Returns as soon as every folder's existing rows are loaded and reconciled
/// against the files on disk — seconds, not minutes — so the story can open
/// and search what is already indexed. The photos still missing a vector are
/// embedded in the background in batches of 16, each batch appended and
/// synced to `image_vectors.bin` before the next starts (`clip_index_progress`
/// per batch, `clip_index_complete` at the end). A previous story's build is
/// cancelled first.
#[tauri::command]
pub async fn build_media_index(
    app: AppHandle,
    state: State<'_, AnalysisState>,
    story_path: String,
    character_paths: Option<Vec<String>>,
) -> Result<MediaIndexStatus, String> {
    let clip = state.clip_handle().await?;

    let story_path = PathBuf::from(&story_path);
    let mut folders: Vec<PathBuf> = Vec::new();
    // Story media = the story folder itself (2026-10-11); its vectors
    // live at the story root. A pre-2026-10-11 `<story>/media/.clip_index.bin`
    // is a stale derived cache: left untouched, never read.
    if story_path.is_dir() {
        folders.push(story_path.clone());
    }
    for p in character_paths.unwrap_or_default() {
        let p = PathBuf::from(p);
        if p.exists() && !folders.contains(&p) {
            folders.push(p);
        }
    }

    // Cancel the previous build (another story, or a reload) and take a new
    // generation + cancel flag for this one.
    let cancel = {
        let mut slot = state.clip_index_cancel.lock().map_err(|_| "cancel lock poisoned".to_string())?;
        slot.store(true, Ordering::Relaxed);
        let fresh = Arc::new(AtomicBool::new(false));
        *slot = fresh.clone();
        fresh
    };
    let generation = state.clip_build_generation.fetch_add(1, Ordering::SeqCst) + 1;

    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::Media,
        Severity::Safe,
        "build_media_index",
        format!("Indexing story {} + {} character folders", story_path.display(), folders.len().saturating_sub(1)),
    ));

    // Fast half: open + reconcile every folder on a blocking thread.
    let models = index_models(&app, &clip).await;
    let folders_for_prepare = folders.clone();
    let prepared: Vec<PreparedFolder> = tokio::task::spawn_blocking(move || {
        folders_for_prepare.iter().map(|f| prepare_folder(f, models)).collect()
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?;

    for p in &prepared {
        emit_open_report(&app, p);
    }

    // Publish the live rows now; a stale generation must not replace a
    // newer story's set.
    if state.clip_build_generation.load(Ordering::SeqCst) != generation {
        return Err("superseded by a newer index build".to_string());
    }
    {
        let mut indices = state.indices.lock().await;
        indices.clear();
        for p in &prepared {
            indices.insert(p.index.clone());
        }
    }

    let pending_total: usize = prepared.iter().map(|p| p.pending.len()).sum();
    let status = MediaIndexStatus {
        folders_indexed: prepared.len() as u32,
        total_images: prepared.iter().map(|p| p.live as u32).sum(),
        new_images: pending_total as u32,
        build_running: pending_total > 0,
    };
    let _ = app.emit("media_index_updated", &status);

    if pending_total == 0 {
        let _ = app.emit_transparency_log(TransparencyLogEntry::new(
            Category::Media,
            Severity::Safe,
            "build_media_index",
            format!("Index up to date: {} images across {} folders", status.total_images, status.folders_indexed),
        ));
        let _ = app.emit(
            "clip_index_complete",
            ClipIndexComplete { folders: status.folders_indexed, indexed: 0, failed: 0, cancelled: false, elapsed_ms: 0 },
        );
        // Descriptions may still be new (a VLM pass since the last open).
        let app_for_text = app.clone();
        tokio::task::spawn_blocking(move || run_text_pass(&app_for_text, &prepared, &cancel));
        return Ok(status);
    }

    // Slow half: embed in the background (CLIP rows, then the description
    // text rows).
    state.clip_build_running.store(true, Ordering::Relaxed);
    let running = state.clip_build_running.clone();
    let app_for_build = app.clone();
    tokio::task::spawn_blocking(move || {
        let _ = run_clip_build(app_for_build.clone(), clip, &prepared, cancel.clone());
        run_text_pass(&app_for_build, &prepared, &cancel);
        running.store(false, Ordering::Relaxed);
    });

    Ok(status)
}

/// Stop the background CLIP build after the batch in flight. The rows
/// already written stay; the next `build_media_index` resumes from there.
#[tauri::command]
pub async fn cancel_media_index(
    app: AppHandle,
    state: State<'_, AnalysisState>,
) -> Result<bool, String> {
    let was_running = state.clip_build_running.load(Ordering::Relaxed);
    if let Ok(slot) = state.clip_index_cancel.lock() {
        slot.store(true, Ordering::Relaxed);
    }
    if was_running {
        let _ = app.emit_transparency_log(TransparencyLogEntry::new(
            Category::Media,
            Severity::Safe,
            "cancel_media_index",
            "[CLIP] Indexing cancelled; finished batches are kept and resume next time".to_string(),
        ));
    }
    Ok(was_running)
}

/// Search media using CLIP text-to-image similarity.
///
/// `folderPrefixes` (absolute folder paths) restrict the scored rows to
/// those folders inside each index: a character's outfit folder, the
/// character root, or the story path. Empty means every indexed row.
#[tauri::command]
pub async fn search_media(
    app: AppHandle,
    state: State<'_, AnalysisState>,
    text_state: State<'_, TextEmbedState>,
    query: String,
    negative: Option<String>,
    top_k: Option<u32>,
    folder_prefixes: Option<Vec<String>>,
    hybrid: Option<bool>,
    negative_weight: Option<f32>,
    text_negative_weight: Option<f32>,
    text_rrf_weight: Option<f32>,
) -> Result<Vec<MediaSearchResult>, String> {
    let clip = state.clip_handle().await?;
    let top_k = top_k.unwrap_or(20) as usize;
    // Tauri maps snake_case arguments to camelCase for the frontend
    // (`folderPrefixes`, `negativeWeight`, `textNegativeWeight` in bridge.ts).
    let prefixes = folder_prefixes.unwrap_or_default();
    let terms = negative.as_deref().map(crate::analysis::media_index::negative_terms).unwrap_or_default();

    // `media_not` strength per side. The overrides exist for the Media
    // Search Tester's tuning sliders and are honoured in development builds
    // only; release builds always use the shipped constants.
    let dev = cfg!(debug_assertions);
    let image_weight = negative_weight
        .filter(|_| dev)
        .unwrap_or(crate::analysis::media_index::IMAGE_NEGATIVE_WEIGHT);
    let text_weight = text_negative_weight
        .filter(|_| dev)
        .unwrap_or(crate::analysis::media_index::TEXT_NEGATIVE_WEIGHT);
    // Description weight in the hybrid fusion (tester slider, dev only).
    let rrf_weight = text_rrf_weight
        .filter(|_| dev)
        .unwrap_or(crate::analysis::media_index::TEXT_RRF_WEIGHT);

    // Hybrid retrieval is always on. `hybrid: false` is the Media Search
    // Tester's image-only arm and is honoured in development builds only.
    // The query's (and each negative term's) description-text embedding
    // comes from the memory recall model (BGE-small); a failure there
    // degrades to CLIP-only.
    let hybrid_on = hybrid.filter(|_| dev).unwrap_or(true);
    let text_vectors: Option<(Vec<f32>, Vec<Vec<f32>>)> = if hybrid_on {
        let mut embedder = text_state.embedder.lock().await;
        let embedded = embedder.embed_query(&query).and_then(|q| {
            let negs = terms.iter().map(|t| embedder.embed_query(t)).collect::<Result<Vec<_>, _>>()?;
            Ok((q, negs))
        });
        match embedded {
            Ok(v) => Some(v),
            Err(e) => {
                let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                    Category::Media,
                    Severity::Warning,
                    "search_media",
                    format!("Hybrid search fell back to CLIP-only: text embedding failed ({e})"),
                ));
                None
            }
        }
    } else {
        None
    };
    let text_query = text_vectors.as_ref().map(|(q, _)| q);

    let opts = crate::analysis::media_index::SearchOptions {
        negative_terms: &terms,
        image_negative_weight: image_weight,
        hybrid: text_vectors.as_ref().map(|(q, negs)| crate::analysis::media_index::HybridText {
            query: q,
            negatives: negs,
            negative_weight: text_weight,
            rrf_weight,
        }),
        template: false,
    };
    let indices = state.indices.lock().await;
    let results = indices.search(&clip, &query, top_k, &prefixes, &opts)?;

    let label = if text_query.is_some() { "Hybrid (CLIP + descriptions)" } else { "CLIP" };
    let top_summary = if let Some(top) = results.first() {
        match top.negative_penalty {
            Some(penalty) => format!(
                "{label} search '{}': {} results (top adjusted: {:.3}, raw: {:.3}, penalty: {:.3})",
                query,
                results.len(),
                top.similarity,
                top.raw_similarity,
                penalty
            ),
            None => format!(
                "{label} search '{}': {} results (top raw score: {:.3})",
                query,
                results.len(),
                top.similarity
            ),
        }
    } else {
        format!("{label} search '{}': 0 results", query)
    };

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Media,
            Severity::Safe,
            "search_media",
            top_summary,
        )
        .with_details(json!({
            "query": query,
            "negative": negative,
            "negative_terms": terms,
            "image_negative_weight": image_weight,
            "text_negative_weight": text_query.map(|_| text_weight),
            "top_k": top_k,
            "folder_prefixes": prefixes,
            "hybrid": text_query.is_some(),
            "result_count": results.len(),
            "top_results": results.iter().take(7).map(|r| json!({
                "path": r.path,
                "similarity": r.similarity,
                "raw_similarity": r.raw_similarity,
                "negative_similarity": r.negative_similarity,
                "negative_penalty": r.negative_penalty,
                "fused_score": r.fused_score,
                "clip_rank": r.clip_rank,
                "text_rank": r.text_rank,
                "text_similarity": r.text_similarity,
                "text_negative_similarity": r.text_negative_similarity,
            })).collect::<Vec<_>>(),
        })),
    );

    Ok(results)
}

/// Index a single folder synchronously (media tester / manual use): opens,
/// reconciles, embeds every pending photo, then adds it to the live set.
#[tauri::command]
pub async fn index_single_folder(
    app: AppHandle,
    state: State<'_, AnalysisState>,
    folder_path: String,
) -> Result<MediaIndexStatus, String> {
    let clip = state.clip_handle().await?;
    let folder = PathBuf::from(&folder_path);
    let cancel = Arc::new(AtomicBool::new(false));

    let models = index_models(&app, &clip).await;
    let clip_for_task = clip.clone();
    let app_for_task = app.clone();
    let (prepared, complete) = tokio::task::spawn_blocking(move || {
        let prepared = prepare_folder(&folder, models);
        emit_open_report(&app_for_task, &prepared);
        let pending = prepared.pending.len();
        let complete = if pending > 0 {
            Some(run_clip_build(app_for_task, clip_for_task, std::slice::from_ref(&prepared), cancel))
        } else {
            None
        };
        (prepared, complete)
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?;

    let total = prepared.index.read().map(|i| i.len()).unwrap_or(0) as u32;
    {
        let mut indices = state.indices.lock().await;
        indices.insert(prepared.index.clone());
    }

    let status = MediaIndexStatus {
        folders_indexed: 1,
        total_images: total,
        new_images: complete.as_ref().map(|c| c.indexed).unwrap_or(0),
        build_running: false,
    };
    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::Media,
        Severity::Safe,
        "index_single_folder",
        format!("Indexed {}: {} images ({} new)", folder_path, status.total_images, status.new_images),
    ));
    Ok(status)
}

// ─── Sidecar Scanning ───────────────────────────────────────────────────

/// Every root the VLM pass covers: each story folder (the whole story; its
/// `characters/` cast is skipped by `discover_images` and scanned from each
/// cast member's own root), each story-owned cast member, plus every library
/// character folder.
fn sidecar_roots() -> Vec<PathBuf> {
    let paths = get_paths();

    let mut dirs_to_scan: Vec<PathBuf> = Vec::new();

    // Scan every story folder + each story's own character cast
    // (story-owned characters get VLM sidecars like library ones do)
    if let Ok(entries) = std::fs::read_dir(&paths.stories) {
        for entry in entries.flatten() {
            let story_dir = entry.path();
            let hidden = entry.file_name().to_string_lossy().starts_with('.');
            // Only real story folders (an `.ink` at the root) — that is also
            // what makes `discover_images` skip the cast below.
            if hidden || !crate::fs::is_story_root(&story_dir) {
                continue;
            }
            dirs_to_scan.push(story_dir);
            let story_chars = entry.path().join(crate::fs::STORY_CAST_FOLDER);
            if let Ok(chars) = std::fs::read_dir(&story_chars) {
                for c in chars.flatten() {
                    if c.path().is_dir() {
                        dirs_to_scan.push(c.path());
                    }
                }
            }
        }
    }

    // Scan all library character folders
    if let Ok(entries) = std::fs::read_dir(&paths.characters) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                dirs_to_scan.push(entry.path());
            }
        }
    }

    dirs_to_scan
}

/// Scan all story + character folders for images missing .txt sidecars.
///
/// Returns per-folder counts only (no paths): `start_analysis` walks the
/// folders itself, so a 10k-image library never crosses IPC as a list.
#[tauri::command]
pub async fn scan_missing_sidecars(app: AppHandle) -> Result<SidecarScan, String> {
    let dirs_to_scan = sidecar_roots();
    let folder_count = dirs_to_scan.len();
    let scan = tokio::task::spawn_blocking(move || pipeline::scan_folders(&dirs_to_scan))
        .await
        .map_err(|e| format!("Sidecar scan failed: {}", e))?;

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Media,
            Severity::Safe,
            "scan_missing_sidecars",
            format!(
                "Scanned {} folders: {} images, {} missing descriptions{}",
                folder_count,
                scan.total_images,
                scan.total_missing,
                if scan.total_failed_skipped > 0 {
                    format!(
                        ", {} skipped after repeated failures (.vlm_failed)",
                        scan.total_failed_skipped
                    )
                } else {
                    String::new()
                }
            ),
        )
        .with_details(json!({
            "folders": scan.folders.iter().filter(|f| f.missing > 0 || f.failed_skipped > 0).collect::<Vec<_>>(),
        })),
    );

    Ok(scan)
}

/// Largest `read_media_descriptions` request; the bridge wrapper chunks.
pub const MEDIA_DESCRIPTIONS_MAX: usize = 64;

/// One media file's sidecar text, read on demand.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaDescription {
    pub path: String,
    /// Raw sidecar content; `None` when the file has no sidecar.
    pub description: Option<String>,
}

/// Read the sidecar descriptions of a few media files (lazy descriptions,
/// 2026-10-03). Story and character loads no longer read every `.txt`; the
/// planner and `# shot:` ask for the handful of candidates they consider.
/// At most [`MEDIA_DESCRIPTIONS_MAX`] paths per call.
#[tauri::command]
pub async fn read_media_descriptions(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<MediaDescription>, String> {
    if paths.len() > MEDIA_DESCRIPTIONS_MAX {
        return Err(format!(
            "read_media_descriptions: {} paths requested, at most {} per call",
            paths.len(),
            MEDIA_DESCRIPTIONS_MAX
        ));
    }
    let requested = paths.clone();
    let out = tokio::task::spawn_blocking(move || {
        paths
            .into_iter()
            .map(|p| {
                let description = format::sidecar_read_path(Path::new(&p))
                    .and_then(|txt| std::fs::read_to_string(txt).ok());
                MediaDescription { path: p, description }
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| format!("read_media_descriptions failed: {}", e))?;

    let found = out.iter().filter(|d| d.description.is_some()).count();
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Media,
            Severity::Safe,
            "read_media_descriptions",
            format!(
                "Read {} sidecar description{} ({} without)",
                found,
                if found == 1 { "" } else { "s" },
                out.len() - found
            ),
        )
        .with_details(json!({ "paths": requested })),
    );
    Ok(out)
}

// ─── VLM Commands ───────────────────────────────────────────────────────

/// Start VLM analysis ("Describing images").
///
/// `folders`: root folders to walk (the launcher passes the roots the scan
/// reported); `filePaths`: explicit images (the VLM comparison tool). Either
/// or both. `force` removes the targets' existing sidecars and `.vlm_failed`
/// entries first so they are described again.
#[tauri::command]
pub async fn start_analysis(
    app: AppHandle,
    state: State<'_, AnalysisState>,
    folders: Option<Vec<String>>,
    file_paths: Option<Vec<String>>,
    vlm_port: u16,
    vlm_prompt: Option<String>,
    force: Option<bool>,
    output_root: Option<String>,
) -> Result<(), String> {
    if state.vlm_active.load(Ordering::Relaxed) {
        return Err("Analysis already running".to_string());
    }

    let folder_roots: Vec<PathBuf> = folders
        .unwrap_or_default()
        .iter()
        .map(PathBuf::from)
        .collect();
    let file_paths: Vec<PathBuf> = file_paths
        .unwrap_or_default()
        .iter()
        .map(PathBuf::from)
        .collect();
    if folder_roots.is_empty() && file_paths.is_empty() {
        return Err("start_analysis: no folders or files given".to_string());
    }
    // DEV TOOLING — prompt experiments (`outputRoot`): every image of the
    // folders is described into `<userdata>/search_eval/<outputRoot>/
    // <content-relative folder>/<rel>.txt`; the real sidecars are neither
    // read nor touched. Release builds refuse it.
    let scratch_root: Option<PathBuf> = match output_root {
        Some(name) => {
            if !cfg!(debug_assertions) {
                return Err("start_analysis outputRoot is only available in development builds".to_string());
            }
            if folder_roots.is_empty() {
                return Err("start_analysis outputRoot needs folders".to_string());
            }
            let p = PathBuf::from(&name);
            Some(if p.is_absolute() { p } else { get_paths().userdata.join("search_eval").join(p) })
        }
        None => None,
    };

    state.vlm_active.store(true, Ordering::Relaxed);
    let cancel = CancelHandle::new();
    *state.vlm_cancel.lock().unwrap_or_else(|p| p.into_inner()) = cancel.clone();
    let vlm_active = state.vlm_active.clone();
    let progress_lock = state.vlm_progress.clone();
    *progress_lock.lock().await = AnalysisProgress {
        is_running: true,
        ..Default::default()
    };

    // Walk the folders off the async runtime (one stat per image).
    let force_flag = force.unwrap_or(false) && scratch_root.is_none();
    let jobs = {
        let folder_roots = folder_roots.clone();
        let file_paths = file_paths.clone();
        let scratch_root = scratch_root.clone();
        tokio::task::spawn_blocking(move || {
            if let Some(out) = scratch_root {
                let pairs: Vec<(PathBuf, PathBuf)> = folder_roots
                    .iter()
                    .map(|root| (root.clone(), out.join(content_relative(&root.display().to_string()))))
                    .collect();
                return pipeline::plan_scratch_jobs(&pairs);
            }
            let mut jobs = pipeline::plan_folder_jobs(&folder_roots, force_flag);
            jobs.extend(pipeline::plan_file_jobs(&file_paths, force_flag));
            jobs
        })
        .await
        .map_err(|e| {
            vlm_active.store(false, Ordering::Relaxed);
            format!("Could not plan the analysis: {}", e)
        })?
    };
    let file_count: usize = jobs.iter().map(|j| j.files.len()).sum();

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Media,
            Severity::Safe,
            "start_analysis",
            format!(
                "Describing images: {} to describe in {} folder{}{}{}",
                file_count,
                jobs.len(),
                if jobs.len() == 1 { "" } else { "s" },
                if force_flag { " (forced re-analysis)" } else { "" },
                scratch_root
                    .as_ref()
                    .map(|p| format!(" (prompt experiment → {}; real sidecars untouched)", p.display()))
                    .unwrap_or_default()
            ),
        )
        .with_details(json!({
            "folders": folder_roots.iter().map(|p| p.display().to_string()).collect::<Vec<_>>(),
            "file_paths": file_paths.len(),
            "force": force_flag,
            "scratch_root": scratch_root.as_ref().map(|p| p.display().to_string()),
        })),
    );

    // Say which prompt the descriptions come from, and flag a models.yml
    // prompt the sidecar parser can't read (no DESCRIPTION:/TAGS: sections).
    if vlm_prompt.is_none() {
        if let Some(custom) = crate::fs::resolve_models().vlm.prompt {
            let missing = crate::analysis::vlm::missing_prompt_sections(&custom);
            let (severity, message) = if missing.is_empty() {
                (Severity::Safe, format!("Using the custom VLM prompt from models.yml ({} chars)", custom.len()))
            } else {
                (
                    Severity::Warning,
                    format!(
                        "Custom VLM prompt in models.yml never asks for {} — descriptions may be saved without tags",
                        missing.join(" or ")
                    ),
                )
            };
            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(Category::Media, severity, "start_analysis", message)
                    .with_details(serde_json::json!({ "prompt": custom, "missing_sections": missing })),
            );
        }
    }

    // Spawn analysis pipeline in background. Progress/completion go out as
    // Tauri events; Transparency rows through the pane (Rule 5).
    let app_clone = app.clone();
    tokio::spawn(async move {
        let emitter = app_clone.clone();
        let _ = pipeline::run_analysis(
            jobs,
            vlm_port,
            vlm_prompt,
            cancel,
            progress_lock,
            move |event| match event {
                AnalysisEvent::Progress(p) => {
                    let _ = emitter.emit("analysis_progress", &p);
                }
                AnalysisEvent::Complete(done) => {
                    let _ = emitter.emit("analysis_complete", &done);
                }
                AnalysisEvent::Log(entry) => {
                    let _ = emitter.emit_transparency_log(entry);
                }
            },
        )
        .await;
        vlm_active.store(false, Ordering::Relaxed);
    });

    Ok(())
}

/// Get current analysis progress.
#[tauri::command]
pub async fn get_analysis_progress(
    state: State<'_, AnalysisState>,
) -> Result<AnalysisProgress, String> {
    let progress = state.vlm_progress.lock().await;
    Ok(progress.clone())
}

/// Cancel the running analysis pipeline.
#[tauri::command]
pub async fn cancel_analysis(
    app: AppHandle,
    state: State<'_, AnalysisState>,
) -> Result<(), String> {
    // Flag + notify: the request in flight is dropped, not awaited to its
    // 120 s timeout.
    state
        .vlm_cancel
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .cancel();

    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::Media,
        Severity::Safe,
        "cancel_analysis",
        "Describing images cancelled by user".to_string(),
    ));

    Ok(())
}

// ─── Model Registry ─────────────────────────────────────────────────────

/// List available analysis models with install status.
#[tauri::command]
pub async fn list_analysis_models() -> Result<Vec<ModelInfo>, String> {
    let paths = get_paths();
    // Custom models now live in models.yml; merge in any legacy entries still in
    // settings.json so old installs don't lose them.
    let mut custom = crate::fs::get_models_config().custom_models;
    custom.extend(crate::fs::get_settings().media_analysis.custom_models);
    Ok(crate::analysis::models::list_models(&paths.models, &custom))
}

// ─── VLM Comparison Tool ───────────────────────────────────────────────

/// A VLM + mmproj pair discovered on disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VlmModelPair {
    pub name: String,
    pub model_path: String,
    pub mmproj_path: String,
    pub model_size_bytes: u64,
    pub is_configured: bool,
    /// The pair image analysis uses right now (`vlm_select`).
    #[serde(default)]
    pub in_use: bool,
}

/// Request to run a single model's comparison batch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VlmComparisonRequest {
    pub model_name: String,
    pub model_path: String,
    pub mmproj_path: String,
    pub image_paths: Vec<String>,
    pub prompt: Option<String>,
}

/// Result for a single image within a comparison batch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VlmImageResult {
    pub image_path: String,
    pub filename: String,
    pub raw_output: String,
    pub description: String,
    pub tags: Vec<String>,
    pub inference_ms: u64,
    pub error: Option<String>,
}

/// Result for an entire model's comparison batch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VlmComparisonResult {
    pub model_name: String,
    pub model_path: String,
    pub success: bool,
    pub error: Option<String>,
    pub load_ms: u64,
    pub total_inference_ms: u64,
    pub avg_inference_ms: u64,
    pub results: Vec<VlmImageResult>,
}

/// Progress event emitted per-image during a comparison batch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VlmComparisonProgress {
    pub model_name: String,
    pub current_image: u32,
    pub total_images: u32,
    pub current_filename: String,
    pub phase: String,
}

/// Scan models/ for VLM + mmproj GGUF pairs.
///
/// Pairs are decided from GGUF metadata, not filenames: a projector's
/// `projection_dim` must equal the model's `embedding_length`, and its
/// `projector_type` must name the model's architecture. See
/// `crate::llm::gguf::projector_pairs_with`.
///
/// A model may legitimately have more than one projector — two builds of the
/// same one at different precisions, say — and each is listed.
#[tauri::command]
pub async fn list_vlm_model_pairs() -> Result<Vec<VlmModelPair>, String> {
    use crate::llm::gguf;

    let paths = get_paths();
    let models_dir = &paths.models;

    // One walker for all recursive discovery (backend invariant), so a
    // projector in a nested folder is found too.
    let entries: Vec<(String, PathBuf, gguf::GgufIdentity)> = crate::fs::walk_files(models_dir)
        .into_iter()
        .filter(|file| gguf::has_gguf_extension(&file.path))
        .filter_map(|file| {
            gguf::read_model_identity(&file.path)
                .ok()
                .map(|id| (file.relative, file.path, id))
        })
        .collect();

    let in_use = vlm_select::effective_vlm_pair();
    let is_used = |model: &str, mmproj: &str| {
        in_use.as_ref().is_some_and(|pair| pair.model == model && pair.mmproj == mmproj)
    };

    // The "configured" VLM is whatever the registry resolves to (code defaults
    // <- models.yml); `in_use` is what the analysis loader will run.
    let reg = crate::fs::resolve_models();
    let configured_model = Some(reg.vlm.model_path.clone());
    let configured_mmproj = Some(reg.vlm.mmproj_path.clone());

    let mut pairs: Vec<VlmModelPair> = Vec::new();

    for (model_rel, model_path, model_id) in &entries {
        if gguf::classify(model_id) != gguf::GgufRole::Chat {
            continue;
        }
        for (mmproj_rel, _, mmproj_id) in &entries {
            if !gguf::projector_pairs_with(mmproj_id, model_id) {
                continue;
            }
            let stem = model_path
                .file_stem()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            pairs.push(VlmModelPair {
                name: derive_display_name(&stem),
                model_path: model_rel.clone(),
                mmproj_path: mmproj_rel.clone(),
                model_size_bytes: std::fs::metadata(model_path).map(|m| m.len()).unwrap_or(0),
                is_configured: configured_model.as_deref() == Some(model_rel.as_str())
                    && configured_mmproj.as_deref() == Some(mmproj_rel.as_str()),
                in_use: is_used(model_rel, mmproj_rel),
            });
        }
    }

    // Ensure the configured pair is always included even if detection missed it
    if let (Some(ref model), Some(ref mmproj)) = (configured_model, configured_mmproj) {
        let already = pairs.iter().any(|p| p.model_path == *model && p.mmproj_path == *mmproj);
        if !already {
            let model_full = if PathBuf::from(model).is_absolute() {
                PathBuf::from(model)
            } else {
                models_dir.join(model)
            };
            if model_full.exists() {
                let size = std::fs::metadata(&model_full)
                    .map(|m| m.len())
                    .unwrap_or(0);
                let stem = model_full
                    .file_stem()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default();
                pairs.push(VlmModelPair {
                    name: derive_display_name(&stem),
                    model_path: model.clone(),
                    mmproj_path: mmproj.clone(),
                    model_size_bytes: size,
                    is_configured: true,
                    in_use: is_used(model, mmproj),
                });
            }
        }
    }

    Ok(pairs)
}

/// Strip common GGUF quant suffixes from a model name stem.
/// e.g. "Qwen3-VL-4B-Instruct-Q4_K_M" -> "Qwen3-VL-4B-Instruct"
/// e.g. "gemma-4-26B-A4B-it-UD-Q6_K" -> "gemma-4-26B-A4B-it-UD"
fn strip_quant_suffix(name: &str) -> String {
    // Common GGUF quantization suffixes
    let quant_patterns = [
        "-Q2_K", "-Q3_K_S", "-Q3_K_M", "-Q3_K_L", "-Q4_0", "-Q4_1",
        "-Q4_K_S", "-Q4_K_M", "-Q5_0", "-Q5_1", "-Q5_K_S", "-Q5_K_M",
        "-Q6_K", "-Q8_0", "-F16", "-F32", "-IQ1_S", "-IQ2_XXS", "-IQ2_XS",
        "-IQ3_XXS", "-IQ3_XS", "-IQ4_NL", "-IQ4_XS",
    ];
    let upper = name.to_uppercase();
    for suffix in quant_patterns {
        if upper.ends_with(suffix) {
            return name[..name.len() - suffix.len()].to_string();
        }
    }
    name.to_string()
}

/// Derive a human-readable display name from a GGUF filename stem.
/// e.g. "Qwen3-VL-4B-Instruct-Q4_K_M" -> "Qwen3 VL 4B"
pub(crate) fn derive_display_name(stem: &str) -> String {
    let base = strip_quant_suffix(stem);
    // Remove common suffixes that are not useful for display
    let cleaned = base
        .replace("-Instruct", "")
        .replace("-instruct", "")
        .replace("-it-UD", "")
        .replace("-it", "");
    // Replace hyphens with spaces for readability
    cleaned.replace('-', " ").trim().to_string()
}

/// Run a VLM comparison batch: load one model, process all images, stop server.
///
/// Takes explicit model+mmproj paths (not from settings) so the comparison
/// tool can test arbitrary models. Returns structured results with timing.
/// On model load failure, returns `success: false` with the full error
/// (does not propagate as Err).
#[tauri::command]
pub async fn run_vlm_comparison_batch(
    app: AppHandle,
    state: State<'_, LlmState>,
    request: VlmComparisonRequest,
) -> Result<VlmComparisonResult, String> {
    let paths = get_paths();

    // Resolve model path
    let model_path = if PathBuf::from(&request.model_path).is_absolute() {
        PathBuf::from(&request.model_path)
    } else {
        paths.models.join(&request.model_path)
    };
    if !model_path.exists() {
        return Ok(VlmComparisonResult {
            model_name: request.model_name.clone(),
            model_path: request.model_path.clone(),
            success: false,
            error: Some(format!("Model file not found: {}", model_path.display())),
            load_ms: 0,
            total_inference_ms: 0,
            avg_inference_ms: 0,
            results: Vec::new(),
        });
    }

    // Resolve mmproj path
    let mmproj_path = if PathBuf::from(&request.mmproj_path).is_absolute() {
        PathBuf::from(&request.mmproj_path)
    } else {
        paths.models.join(&request.mmproj_path)
    };
    if !mmproj_path.exists() {
        return Ok(VlmComparisonResult {
            model_name: request.model_name.clone(),
            model_path: request.model_path.clone(),
            success: false,
            error: Some(format!("mmproj file not found: {}", mmproj_path.display())),
            load_ms: 0,
            total_inference_ms: 0,
            avg_inference_ms: 0,
            results: Vec::new(),
        });
    }

    // Emit loading progress
    let _ = app.emit(
        "vlm_comparison_progress",
        &VlmComparisonProgress {
            model_name: request.model_name.clone(),
            current_image: 0,
            total_images: request.image_paths.len() as u32,
            current_filename: String::new(),
            phase: "loading".to_string(),
        },
    );

    let binary_path = super::llm_commands::find_llama_server_binary()?;

    let load_start = Instant::now();

    let config = ServerConfig {
        binary_path,
        model_path: model_path.clone(),
        port: 0,
        n_gpu_layers: None,
        ctx_size: 8192,
        n_parallel: 1,
        cont_batching: false,
        slot_save_path: None,
        mmproj_path: Some(mmproj_path),
        // Same picture detail as the analysis pipeline, so a comparison run
        // shows what "Describing images" would write.
        image_tokens: crate::fs::resolve_models().vlm.image_tokens,
        // Vision comparison runs the model plainly; speculation is disabled
        // under multimodal regardless.
        draft: None,
        fit_target_mib: crate::llm::hardware::simulated_fit_target_mib(),
    };

    let load_result = super::llm_commands::with_model_load(&app, &state, &request.model_path, async {
        if let Some(server) = state.server.lock().await.take() {
            let _ = server.stop().await;
        }
        *state.client.lock().await = None;
        let server = LlamaServer::new(config);
        server.start_with_progress(&|phase| super::llm_commands::load_phase(&app, &state, phase)).await?;
        Ok(server)
    }).await;

    let llama_server = match load_result {
        Ok(server) => server,
        Err(e) => {
            if e == crate::llm::loading::LOAD_CANCELLED {
                return Err(e);
            }
            let _ = app.emit(
                "vlm_comparison_progress",
                &VlmComparisonProgress {
                    model_name: request.model_name.clone(),
                    current_image: 0,
                    total_images: request.image_paths.len() as u32,
                    current_filename: String::new(),
                    phase: "error".to_string(),
                },
            );

            let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                Category::Media,
                Severity::Safe,
                "vlm_comparison",
                format!("Model load failed for {}: {}", request.model_name, &e),
            ));

            return Ok(VlmComparisonResult {
                model_name: request.model_name,
                model_path: request.model_path,
                success: false,
                error: Some(e),
                load_ms: load_start.elapsed().as_millis() as u64,
                total_inference_ms: 0,
                avg_inference_ms: 0,
                results: Vec::new(),
            });
        }
    };

    let load_ms = load_start.elapsed().as_millis() as u64;
    let port = llama_server.get_port().await.unwrap_or(0);

    // Store server in state so it gets cleaned up properly
    {
        let mut server = state.server.lock().await;
        *server = Some(llama_server);
    }

    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::Media,
        Severity::Safe,
        "vlm_comparison",
        format!(
            "{} loaded in {:.1}s on port {}",
            request.model_name,
            load_ms as f64 / 1000.0,
            port
        ),
    ));

    // Create HTTP client for VLM requests
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let total_images = request.image_paths.len() as u32;
    let mut results: Vec<VlmImageResult> = Vec::new();
    let mut total_inference_ms: u64 = 0;
    let prompt_ref = request.prompt.as_deref();

    for (i, image_path_str) in request.image_paths.iter().enumerate() {
        let image_path = PathBuf::from(image_path_str);
        let filename = image_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        // Emit per-image progress
        let _ = app.emit(
            "vlm_comparison_progress",
            &VlmComparisonProgress {
                model_name: request.model_name.clone(),
                current_image: (i + 1) as u32,
                total_images,
                current_filename: filename.clone(),
                phase: "analyzing".to_string(),
            },
        );

        let infer_start = Instant::now();

        match vlm::analyze_image(&client, &image_path, port, prompt_ref).await {
            Ok(raw_output) => {
                let inference_ms = infer_start.elapsed().as_millis() as u64;
                total_inference_ms += inference_ms;

                let (description, tags, text) = format::parse_vlm_output(&raw_output);
                // The eval UI has no dedicated text field — fold the OCR
                // section into the description it displays.
                let description = match text {
                    Some(text) => format!("{description}\n\n{text}"),
                    None => description,
                };

                results.push(VlmImageResult {
                    image_path: image_path_str.clone(),
                    filename,
                    raw_output,
                    description,
                    tags,
                    inference_ms,
                    error: None,
                });
            }
            Err(e) => {
                let inference_ms = infer_start.elapsed().as_millis() as u64;
                total_inference_ms += inference_ms;

                results.push(VlmImageResult {
                    image_path: image_path_str.clone(),
                    filename: filename.clone(),
                    raw_output: String::new(),
                    description: String::new(),
                    tags: Vec::new(),
                    inference_ms,
                    error: Some(e),
                });
            }
        }
    }

    // Stop the server to release GPU memory before next model
    {
        let mut server = state.server.lock().await;
        if let Some(s) = server.take() {
            let _ = s.stop().await;
        }
    }
    {
        let mut client_lock = state.client.lock().await;
        *client_lock = None;
    }

    let successful = results.iter().filter(|r| r.error.is_none()).count() as u64;
    let avg_inference_ms = if successful > 0 {
        total_inference_ms / successful
    } else {
        0
    };

    // Emit done
    let _ = app.emit(
        "vlm_comparison_progress",
        &VlmComparisonProgress {
            model_name: request.model_name.clone(),
            current_image: total_images,
            total_images,
            current_filename: String::new(),
            phase: "done".to_string(),
        },
    );

    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::Media,
        Severity::Safe,
        "vlm_comparison",
        format!(
            "{} complete: {}/{} images, load {:.1}s, avg {:.1}s/img",
            request.model_name,
            successful,
            total_images,
            load_ms as f64 / 1000.0,
            avg_inference_ms as f64 / 1000.0,
        ),
    ));

    Ok(VlmComparisonResult {
        model_name: request.model_name,
        model_path: request.model_path,
        success: true,
        error: None,
        load_ms,
        total_inference_ms,
        avg_inference_ms,
        results,
    })
}

// ─── Model Download Commands ───────────────────────────────────────────

use crate::analysis::download::{
    self, DownloadProgress, DownloadState, ModelRole, ModelRoleStatus,
};
use crate::analysis::download_resume::{self, DownloadRequest, InterruptedDownload, ResumeState};

fn resume_record_path() -> PathBuf {
    get_paths().userdata.join("download_resume.json")
}

fn begin_download(app: &AppHandle, state: &AnalysisState, request: DownloadRequest, label: String, filename: Option<String>) -> Result<InterruptedDownload, String> {
    state.download_active.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "A download is already in progress".to_string())?;
    let record = match download_resume::save(&resume_record_path(), request, label, filename) {
        Ok(record) => record,
        Err(e) => {
            state.download_active.store(false, Ordering::SeqCst);
            return Err(format!("Cannot save download for resume: {e}"));
        }
    };
    state.download_cancel.store(false, Ordering::Relaxed);
    let _ = app.emit_transparency_log(TransparencyLogEntry::new(Category::DiskWrite, Severity::Info,
        "model_download", format!("Saved resumable download: {}", record.label)));
    let _ = app.emit("interrupted-download-changed", ResumeState { active: true, download: None });
    Ok(record)
}

fn finish_download(app: &AppHandle, active: &AtomicBool, record: &InterruptedDownload, success: bool) {
    if success {
        if let Err(e) = download_resume::complete(&resume_record_path(), &record.id) {
            log::warn!("Could not clear completed download resume record: {e}");
        }
    }
    let pending = download_resume::read(&resume_record_path()).ok().flatten();
    active.store(false, Ordering::SeqCst);
    let _ = app.emit("interrupted-download-changed", ResumeState { active: false, download: pending });
    let _ = app.emit_transparency_log(TransparencyLogEntry::new(Category::DiskWrite, Severity::Info,
        "model_download", if success { "Completed download resume record" } else { "Kept interrupted download for Resume" }));
}

#[tauri::command]
pub async fn get_interrupted_download(app: AppHandle, state: State<'_, AnalysisState>) -> Result<ResumeState, String> {
    let active = state.download_active.load(Ordering::SeqCst);
    let record = if active { None } else { download_resume::read(&resume_record_path())? };
    let _ = app.emit_transparency_log(TransparencyLogEntry::new(Category::DiskRead, Severity::Info,
        "model_download", "Checked interrupted download record"));
    Ok(ResumeState { active, download: record })
}

#[tauri::command]
pub async fn resume_interrupted_download(app: AppHandle, state: State<'_, AnalysisState>, id: String) -> Result<(), String> {
    let record = download_resume::read(&resume_record_path())?
        .filter(|record| record.id == id).ok_or("This interrupted download is no longer available")?;
    match record.request {
        DownloadRequest::Role { role } => download_model(app, state, serde_json::to_value(role).unwrap().as_str().unwrap().to_string()).await,
        DownloadRequest::Chat { files } => download_chat_model_selection(app, state,
            files.into_iter().map(|(url, destination)| ChatDownloadFile { url, destination }).collect()).await,
        DownloadRequest::Story { url, sha256, force_unsafe } => download_story_llm_model(app, state, url, sha256, force_unsafe).await.map(|_| ()),
        DownloadRequest::AllRequired => download_all_required(app, state).await,
    }
}

/// Download a single model by role (e.g., "text_embedding", "vlm", "clip").
#[tauri::command]
pub async fn download_model(
    app: AppHandle,
    state: State<'_, AnalysisState>,
    model_role: String,
) -> Result<(), String> {
    if state.download_active.load(Ordering::Relaxed) {
        return Err("A download is already in progress".to_string());
    }

    let role: ModelRole = serde_json::from_value(json!(model_role))
        .map_err(|_| format!("Unknown model role: {}. Use text_embedding, vlm, clip, or chat_llm", model_role))?;

    let record = begin_download(&app, &state, DownloadRequest::Role { role: role.clone() }, format!("{:?} models", role), None)?;
    let cancel = state.download_cancel.clone();
    let active = state.download_active.clone();

    tokio::spawn(async move {
        let result = download::download_model_files(&app, &role, &cancel).await;
        let success = result.is_ok();

        if let Err(e) = result {
            let _ = app.emit(
                "model_download_progress",
                &DownloadProgress {
                    model_id: format!("{:?}", role),
                    model_name: String::new(),
                    filename: String::new(),
                    file_index: 0,
                    file_count: 0,
                    percent: 0.0,
                    bytes_downloaded: 0,
                    bytes_total: 0,
                    speed: 0.0,
                    state: if e.contains("cancelled") {
                        DownloadState::Cancelled
                    } else {
                        DownloadState::Failed
                    },
                    error: Some(e),
                },
            );
        }
        finish_download(&app, &active, &record, success);
    });

    Ok(())
}

/// List locally downloaded chat GGUFs (name, path, size; no hashing) —
/// the engine-recovery picker and model selectors read this.
#[tauri::command]
pub async fn list_local_chat_models_cmd(
    include_verdicts: Option<bool>,
) -> Result<Vec<download::LocalLlmModel>, String> {
    if include_verdicts.unwrap_or(false) {
        download::list_local_chat_models_with_verdicts()
    } else {
        download::list_local_chat_models(false)
    }
}

/// List the registry repo's chat models with a fit verdict for this machine,
/// plus the optional vision projector and speedup head.
///
/// Fit is judged at the topology a story actually opens — `3 + K` slots, each
/// with its own KV cache — because that, not the file size, is what decides
/// whether a model loads.
#[tauri::command]
pub async fn browse_chat_models(
    app: AppHandle,
    repo: Option<String>,
    allow_fallback: Option<bool>,
) -> Result<crate::analysis::repo::ChatModelBrowse, String> {
    let settings = crate::fs::get_settings();
    let per_slot_ctx = settings.llm.context_size;
    let n_parallel = crate::commands::llm_commands::DIALOGUE_SLOT_BASE
        + settings.llm.max_character_slots.max(1);

    let repo = repo
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| crate::fs::resolve_models().chat_llm.repo);

    let client = reqwest::Client::builder()
        .user_agent("AgenticStory/0.1")
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;

    // A story passes its full `_llm_url` here, so the URL itself names the
    // authored file; a bare repo (the Model Manager's registry default) has
    // none. Deriving it fixes the "Authored model" badge always coming back
    // false — the command used to call the authored-less wrapper.
    let authored_file = crate::analysis::download::infer_filename_from_url(&repo);
    // The story selector asks for the fallback (a smaller sibling's ladder
    // when nothing here is recommendable); the Model Manager browses one
    // repo at a time and does not.
    let browse = if allow_fallback.unwrap_or(false) {
        crate::analysis::repo::browse_chat_models_with_fallback(
            &client,
            &repo,
            n_parallel,
            per_slot_ctx,
            authored_file.as_deref(),
            Some(&app),
        )
        .await?
    } else {
        crate::analysis::repo::browse_chat_models_for(
            &client,
            &repo,
            n_parallel,
            per_slot_ctx,
            authored_file.as_deref(),
            Some(&app),
        )
        .await?
    };

    let fallback_repo = browse.fallback.as_deref().map(|fallback| fallback.repo.clone());
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "model_browse",
            match &fallback_repo {
                Some(fallback) => format!(
                    "Prepared {} model choices for {}; none fits this machine, so {} is recommended instead",
                    browse.options.len(),
                    browse.repo,
                    fallback
                ),
                None => format!("Prepared {} model choices for {}", browse.options.len(), browse.repo),
            },
        )
        .with_details(json!({
            "repo": browse.repo,
            "fallback_repo": fallback_repo,
            "cache_status": browse.cache_status,
            "usable_memory_bytes": browse.budget.usable_bytes,
            "budget_source": browse.budget.source,
            "n_parallel": n_parallel,
            "per_slot_ctx": per_slot_ctx,
        })),
    );

    Ok(browse)
}

/// Download a chat model chosen in the browser, with whichever extras were
/// ticked.
///
/// `destination` names are computed by the browser rather than taken from the
/// URL: unsloth publishes every repo's projector as `mmproj-F16.gguf`, so two
/// families' vision extensions would otherwise overwrite each other.
#[tauri::command]
pub async fn download_chat_model_selection(
    app: AppHandle,
    state: State<'_, AnalysisState>,
    files: Vec<ChatDownloadFile>,
) -> Result<(), String> {
    if state.download_active.load(Ordering::Relaxed) {
        return Err("A download is already in progress".to_string());
    }

    let models_dir = crate::fs::get_paths().models.clone();
    let mut plan: Vec<(String, PathBuf)> = Vec::new();
    for file in &files {
        // Destinations are app-generated, but this command is reachable from
        // the frontend, so keep it inside models/ regardless.
        let name = PathBuf::from(&file.destination);
        if name.components().count() != 1 {
            return Err(format!("Invalid download destination: {}", file.destination));
        }
        plan.push((file.url.clone(), models_dir.join(name)));
    }

    let record = begin_download(&app, &state, DownloadRequest::Chat {
        files: files.iter().map(|file| (file.url.clone(), file.destination.clone())).collect(),
    }, files.first().map(|file| file.destination.clone()).unwrap_or_else(|| "Chat model".into()),
        files.first().map(|file| file.destination.clone()))?;
    let cancel = state.download_cancel.clone();
    let active = state.download_active.clone();

    tokio::spawn(async move {
        let result = download::download_chat_selection(&app, plan, &cancel).await;
        let success = result.is_ok();

        if let Err(e) = result {
            let _ = app.emit(
                "model_download_progress",
                &DownloadProgress {
                    model_id: "chat_llm".to_string(),
                    model_name: String::new(),
                    filename: String::new(),
                    file_index: 0,
                    file_count: 0,
                    percent: 0.0,
                    bytes_downloaded: 0,
                    bytes_total: 0,
                    speed: 0.0,
                    state: if e.contains("cancelled") {
                        DownloadState::Cancelled
                    } else {
                        DownloadState::Failed
                    },
                    error: Some(e),
                },
            );
        }
        finish_download(&app, &active, &record, success);
    });

    Ok(())
}

/// One file the model browser asked for.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct ChatDownloadFile {
    pub url: String,
    /// Filename under `models/`. No directories.
    pub destination: String,
}

/// Preflight the selected story's requested chat/game model.
#[tauri::command]
pub async fn preflight_story_model(
    app: AppHandle,
    story_id: String,
) -> Result<download::StoryModelPreflight, String> {
    Ok(download::preflight_story_model_with_app(&story_id, Some(&app)).await)
}

/// What a story's `_llm_url` asks for, without preflighting: family label and
/// key plus any remembered favorite. Cheap enough for a context-menu open —
/// metadata parse only, no network, no model scans.
#[tauri::command]
pub async fn story_model_request(
    story_id: String,
) -> Result<download::StoryModelRequestInfo, String> {
    download::story_model_request_info(&story_id)
}

/// Download a story-requested chat/game LLM.
#[tauri::command]
pub async fn download_story_llm_model(
    app: AppHandle,
    state: State<'_, AnalysisState>,
    url: String,
    sha256: Option<String>,
    force_unsafe: bool,
) -> Result<String, String> {
    if state.download_active.load(Ordering::Relaxed) {
        return Err("A download is already in progress".to_string());
    }

    let filename = download::infer_filename_from_url(&url);
    let record = begin_download(&app, &state, DownloadRequest::Story {
        url: url.clone(), sha256: sha256.clone(), force_unsafe,
    }, filename.clone().unwrap_or_else(|| "Story model".into()), filename)?;
    let cancel = state.download_cancel.clone();
    let result = download::download_story_llm_model(
        &app,
        &url,
        sha256.as_deref(),
        force_unsafe,
        &cancel,
    )
    .await;

    // The file may already be complete after an app exit between rename and
    // clearing the resume record. That fast path emits no transfer progress.
    let _ = app.emit("model_download_progress", DownloadProgress {
        model_id: "StoryLlm".into(), model_name: "Story LLM".into(),
        filename: record.filename.clone().unwrap_or_default(), file_index: 1, file_count: 1,
        percent: if result.is_ok() { 100.0 } else { 0.0 },
        bytes_downloaded: 0, bytes_total: 0, speed: 0.0,
        state: match &result {
            Ok(_) => DownloadState::Complete,
            Err(e) if e.contains("cancelled") => DownloadState::Cancelled,
            Err(_) => DownloadState::Failed,
        },
        error: result.as_ref().err().cloned(),
    });
    finish_download(&app, &state.download_active, &record, result.is_ok());
    result
}

/// The image-analysis pair "Download All Missing Models" fetches: the quant
/// the fit estimator recommends for this machine, from the recommended tier —
/// exactly what the launcher's offer and the Model Manager pre-select. Not
/// the registry's one-size default (Q5_K_M), which won't fit an 8 GB card.
struct DownloadAllVlmPick {
    /// Files still to fetch, as `(url, filename under models/)`.
    files: Vec<(String, String)>,
    model_file: String,
    mmproj_file: String,
    /// "Gemma 4 E4B UD-Q4_K_XL" — for the log and error copy.
    label: String,
}

/// What "Download All" does about image analysis.
enum DownloadAllVlm {
    /// Fetch the registry's pair: the player pinned one in models.yml, the
    /// recommendation is the built-in default (it then lands in `analysis/`),
    /// or the listing is unavailable.
    Registry,
    /// A pair is already installed.
    Ready,
    Fetch(DownloadAllVlmPick),
}

async fn plan_vlm_for_download_all(app: &AppHandle) -> DownloadAllVlm {
    if registry::get_models_config().vlm_overridden() {
        return DownloadAllVlm::Registry;
    }
    if vlm_select::automatic_vlm_pair().is_some() {
        return DownloadAllVlm::Ready;
    }
    pick_vlm_for_download_all(app).await.map_or(DownloadAllVlm::Registry, DownloadAllVlm::Fetch)
}

/// The recommended row of the size list: the player's own chat model, which
/// only needs its image reader, or the size that fits this machine.
async fn pick_vlm_for_download_all(app: &AppHandle) -> Option<DownloadAllVlmPick> {
    let tiers = match vlm_tiers_for_machine(app).await {
        Ok(tiers) => tiers,
        Err(e) => {
            log::warn!("Download all: no image-analysis listing, fetching the default pair: {e}");
            return None;
        }
    };
    let tier = tiers.iter().find(|t| t.recommended_tier)?;
    let browse = tier.browse.as_ref()?;
    let option = browse.options.iter().find(|o| Some(&o.path) == tier.recommended_path.as_ref())?;
    let projector = browse.projector.as_ref()?;
    let model_file = basename(&option.path);
    // Not when the model is here as a chat model: the registry plan would
    // fetch a second copy of it into analysis/.
    if !option.installed && is_registry_default_pair(&model_file, &projector.destination) {
        return None;
    }
    let mut files = missing_pair_files(
        (&option.url, &model_file, option.installed),
        (&projector.url, &projector.destination, projector.installed),
    );
    // The same file also plays stories, and there the MTP head speeds it up
    // (image analysis itself runs without one).
    let speedup = browse
        .draft
        .as_ref()
        .filter(|head| !option.installed && head.recommended && !head.installed);
    files.extend(speedup.map(|head| (head.url.clone(), head.destination.clone())));
    let label = format!("{} {}", tier.label, option.label);
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "model_download",
            format!("Download all: image-analysis model for this machine is {label} ({:?}), not the default {}",
                option.fit.verdict, basename(registry::VLM_MODEL_PATH)),
        )
        .with_details(json!({
            "tier": tier.id,
            "model": option.path,
            "mmproj": projector.destination,
            "fit": format!("{:?}", option.fit.verdict),
            "budget_bytes": browse.budget.usable_bytes,
            "required_bytes": option.fit.required_bytes,
            "to_download": files.iter().map(|(_, name)| name.clone()).collect::<Vec<_>>(),
        })),
    );
    Some(DownloadAllVlmPick { files, model_file, mmproj_file: projector.destination.clone(), label })
}

/// The registry's own default pair, by file name. The default downloads into
/// `models/analysis/` and the browser into `models/`; both count as installed
/// (`repo::installed_path`), so names are the identity here.
fn is_registry_default_pair(model_file: &str, mmproj_file: &str) -> bool {
    model_file == basename(registry::VLM_MODEL_PATH) && mmproj_file == basename(registry::VLM_MMPROJ_PATH)
}

/// Which of a model + projector pair still has to be fetched:
/// `(url, filename, installed)` each.
fn missing_pair_files(model: (&str, &str, bool), projector: (&str, &str, bool)) -> Vec<(String, String)> {
    [model, projector]
        .into_iter()
        .filter(|(_, _, installed)| !installed)
        .map(|(url, name, _)| (url.to_string(), name.to_string()))
        .collect()
}

/// Point image analysis at the pair Download All fetched: nothing to save
/// when the automatic choice is that pair, else a pin in models.yml.
fn adopt_downloaded_vlm(app: &AppHandle, pick: &DownloadAllVlmPick) -> Result<(), String> {
    let models_dir = get_paths().models.clone();
    let relative = |file: &str| -> Result<String, String> {
        [PathBuf::from(file), Path::new("analysis").join(file)]
            .into_iter()
            .find(|candidate| models_dir.join(candidate).exists())
            .map(|candidate| candidate.to_string_lossy().replace('\\', "/"))
            .ok_or_else(|| format!("{file} is not under models/ after the download"))
    };
    let choice = vlm_choice_for(relative(&pick.model_file)?, relative(&pick.mmproj_file)?)?;
    if is_automatic_choice(&choice) {
        return Ok(());
    }
    let message = format!(
        "Image analysis model set to {} in models.yml (Download All: {} fits this machine)",
        choice.model_path, pick.label
    );
    let details = json!({
        "model_path": choice.model_path,
        "mmproj_path": choice.mmproj_path,
        "model_url": choice.model_url,
        "mmproj_url": choice.mmproj_url,
        "reason": "download_all_recommended",
    });
    save_models_choice(app, &message, details, |cfg| registry::set_vlm_choice(cfg, Some(choice)))
}

/// Download all missing required models (embedding, clip, vlm). The VLM is
/// the size recommended for this machine ([`plan_vlm_for_download_all`]).
#[tauri::command]
pub async fn download_all_required(
    app: AppHandle,
    state: State<'_, AnalysisState>,
) -> Result<(), String> {
    if state.download_active.load(Ordering::Relaxed) {
        return Err("A download is already in progress".to_string());
    }

    let record = begin_download(&app, &state, DownloadRequest::AllRequired, "Required models".into(), None)?;
    let cancel = state.download_cancel.clone();
    let active = state.download_active.clone();

    tokio::spawn(async move {
        let (vlm_files, pick) = match plan_vlm_for_download_all(&app).await {
            DownloadAllVlm::Registry => (None, None),
            DownloadAllVlm::Ready => (Some(Vec::new()), None),
            DownloadAllVlm::Fetch(pick) => {
                let models_dir = get_paths().models.clone();
                let files = pick
                    .files
                    .iter()
                    .map(|(url, name)| (url.clone(), models_dir.join(name)))
                    .collect::<Vec<_>>();
                (Some(files), Some(pick))
            }
        };
        let mut result = download::download_all_required(&app, &cancel, vlm_files).await;
        // The files are on disk whatever the pin does; only the resume
        // record cares about the transfer itself.
        let downloaded = result.is_ok();
        if let (Ok(()), Some(pick)) = (&result, &pick) {
            result = adopt_downloaded_vlm(&app, pick).map_err(|e| {
                format!("Downloaded {}, but couldn't set it as the image analysis model: {e}", pick.label)
            });
        }

        // Always emit a terminal event so the frontend can reset its downloading state,
        // even when all files were already present and no progress events were emitted.
        let (state, error_msg) = match &result {
            Ok(()) => (DownloadState::Complete, None),
            Err(e) => (
                if e.contains("cancelled") {
                    DownloadState::Cancelled
                } else {
                    DownloadState::Failed
                },
                Some(e.clone()),
            ),
        };
        let _ = app.emit(
            "model_download_progress",
            &DownloadProgress {
                model_id: "all_required".to_string(),
                model_name: "Required Models".to_string(),
                filename: String::new(),
                file_index: 1,
                file_count: 1,
                percent: 100.0,
                bytes_downloaded: 0,
                bytes_total: 0,
                speed: 0.0,
                state,
                error: error_msg,
            },
        );
        finish_download(&app, &active, &record, downloaded);
    });

    Ok(())
}

/// Cancel any active download.
#[tauri::command]
pub async fn cancel_download(
    state: State<'_, AnalysisState>,
) -> Result<(), String> {
    state.download_cancel.store(true, Ordering::Relaxed);
    Ok(())
}

/// List install status for all model roles.
#[tauri::command]
pub async fn list_model_status() -> Result<Vec<ModelRoleStatus>, String> {
    Ok(download::list_model_status())
}

/// Delete a model file by its relative path within the models directory.
/// Rejects any path that escapes the models directory.
#[tauri::command]
pub async fn delete_model_file(app: AppHandle, relative_path: String) -> Result<(), String> {
    let canonical = remove_model_file(&relative_path)?;
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(Category::DiskWrite, Severity::Safe, "model_delete",
            format!("Deleted model file {relative_path}"))
            .with_details(json!({ "path": canonical, "disk_operation": "delete" })),
    );
    Ok(())
}

/// Remove one file under `models/` (plus its download stamp), refusing any
/// path that resolves outside the folder. Both sides are canonicalized, so a
/// symlinked models folder still works.
fn remove_model_file(relative_path: &str) -> Result<PathBuf, String> {
    let models_dir = get_paths().models.clone();
    let models_dir = models_dir.canonicalize().unwrap_or(models_dir);
    let canonical = models_dir
        .join(relative_path)
        .canonicalize()
        .map_err(|e| format!("Cannot resolve path: {}", e))?;
    if !canonical.starts_with(&models_dir) || !canonical.is_file() {
        return Err("Path escapes models directory".to_string());
    }
    std::fs::remove_file(&canonical).map_err(|e| format!("Failed to delete file: {}", e))?;
    let _ = std::fs::remove_file(crate::analysis::download_storage::stamp_path(&canonical));
    Ok(canonical)
}

// ─── Model choice (written to models.yml) ──────────────────────────────

use crate::analysis::vlm_select::{self, VLM_CTX, VLM_N_PARALLEL};
use crate::fs::model_registry::{self as registry, VlmChoice, VlmUpgradeStatus};

/// Emitted after the Model Manager changes models.yml.
const MODELS_UPDATED_EVENT: &str = "models://updated";

/// Every model file settings still points at, normalized to `models/`-relative.
fn settings_model_refs() -> std::collections::HashSet<String> {
    let models_dir = get_paths().models.clone();
    let settings = crate::fs::get_settings();
    settings
        .llm
        .model_path
        .iter()
        .chain(settings.llm.story_override_path.iter())
        .chain(settings.llm.story_model_prefs.values().map(|pref| &pref.model_path))
        .map(|path| registry::normalize_model_ref(path, &models_dir))
        .collect()
}

fn model_file_size(relative: &str) -> Option<u64> {
    let path = PathBuf::from(relative);
    let full = if path.is_absolute() { path } else { get_paths().models.join(path) };
    std::fs::metadata(full).ok().filter(|m| m.is_file()).map(|m| m.len())
}

fn current_upgrade_status() -> VlmUpgradeStatus {
    registry::vlm_upgrade_status(
        &registry::get_models_config(),
        model_file_size,
        &settings_model_refs(),
        vlm_select::automatic_vlm_pair().is_some_and(|pair| pair.tuned),
    )
}

/// Save a models.yml edit, log it, and tell the frontend.
fn save_models_choice(
    app: &AppHandle,
    message: &str,
    details: serde_json::Value,
    edit: impl FnOnce(&mut registry::ModelsConfig),
) -> Result<(), String> {
    registry::update_models_config(edit)?;
    let _ = app.log_disk_write("models_yml", &registry::models_yml_path(), message, details);
    let _ = app.emit(MODELS_UPDATED_EVENT, ());
    Ok(())
}

/// Where a file under `models/` was downloaded from, per its download stamp.
fn downloaded_from(relative: &str) -> Option<String> {
    let path = PathBuf::from(relative);
    let full = if path.is_absolute() { path } else { get_paths().models.join(path) };
    download::download_stamp_url(&full)
}

/// A validated VLM pair for models.yml (paths relative to `models/`, or
/// absolute): the model must be a chat model and the projector must belong to
/// it — the same check the pair list uses. URLs come from the download stamps.
fn vlm_choice_for(model_path: String, mmproj_path: String) -> Result<VlmChoice, String> {
    use crate::llm::gguf;

    let identity = |relative: &str| {
        let path = PathBuf::from(relative);
        let full = if path.is_absolute() { path } else { get_paths().models.join(path) };
        gguf::read_model_identity(&full).map_err(|e| format!("Cannot read {relative}: {e}"))
    };
    let model = identity(&model_path)?;
    let mmproj = identity(&mmproj_path)?;
    if gguf::classify(&model) != gguf::GgufRole::Chat || !gguf::projector_pairs_with(&mmproj, &model) {
        return Err(format!("{mmproj_path} is not a vision projector for {model_path}"));
    }
    Ok(VlmChoice {
        model_url: downloaded_from(&model_path),
        mmproj_url: downloaded_from(&mmproj_path),
        model_path,
        mmproj_path,
    })
}

/// Whether image analysis uses this pair without a pin.
fn is_automatic_choice(choice: &VlmChoice) -> bool {
    vlm_select::automatic_vlm_pair()
        .is_some_and(|pair| pair.model == choice.model_path && pair.mmproj == choice.mmproj_path)
}

/// Use a different image-analysis (VLM) pair, or `None` for the automatic
/// choice (the best installed pair). With `prefer_automatic`, a pair the
/// automatic choice lands on anyway is not pinned, so it keeps following the
/// player's models.
///
/// Written to models.yml, with each file's download URL when its stamp knows
/// it — so the file can be shared and the pair re-downloaded elsewhere. The
/// pair must actually belong together (same check the pair list uses).
#[tauri::command]
pub async fn set_vlm_model(
    app: AppHandle,
    model_path: Option<String>,
    mmproj_path: Option<String>,
    prefer_automatic: Option<bool>,
) -> Result<(), String> {
    let choice = match (model_path, mmproj_path) {
        (Some(model_path), Some(mmproj_path)) => Some(vlm_choice_for(model_path, mmproj_path)?),
        (None, None) => None,
        _ => return Err("Choose both a model and its vision projector".to_string()),
    };
    let choice =
        choice.filter(|c| !(prefer_automatic.unwrap_or(false) && is_automatic_choice(c)));

    let message = match &choice {
        Some(c) => format!("Image analysis model set to {} in models.yml", c.model_path),
        None => "Image analysis model set to automatic (best installed) in models.yml".to_string(),
    };
    let details = json!({
        "model_path": choice.as_ref().map(|c| c.model_path.clone()),
        "mmproj_path": choice.as_ref().map(|c| c.mmproj_path.clone()),
        "model_url": choice.as_ref().and_then(|c| c.model_url.clone()),
        "mmproj_url": choice.as_ref().and_then(|c| c.mmproj_url.clone()),
    });
    save_models_choice(&app, &message, details, |cfg| registry::set_vlm_choice(cfg, choice))
}

/// Set the chat model family the browser lists (`org/repo` or any URL into
/// it), or `None` for the app default. The size picked per machine stays in
/// settings.json.
#[tauri::command]
pub async fn set_chat_model_repo(app: AppHandle, repo: Option<String>) -> Result<(), String> {
    let repo = match repo.filter(|r| !r.trim().is_empty()) {
        Some(input) => Some(crate::analysis::repo::derive_repo_id(&input).ok_or_else(|| {
            format!("\"{input}\" is not a Hugging Face repo (expected org/repo or a huggingface.co link)")
        })?),
        None => None,
    };
    let message = match &repo {
        Some(r) => format!("Chat model family set to {r} in models.yml"),
        None => "Chat model family reset to the app default in models.yml".to_string(),
    };
    let details = json!({ "repo": repo });
    save_models_choice(&app, &message, details, |cfg| registry::set_chat_repo(cfg, repo))
}

/// List a repo's models for image analysis, sized for the analysis server
/// (one slot, 8K context — see `load_vlm_internal`). The repo defaults to the
/// current image-analysis model's. Only repos that ship a vision projector
/// qualify; the speedup head is dropped because the analysis server never
/// uses one.
#[tauri::command]
pub async fn browse_vlm_models(
    app: AppHandle,
    repo: Option<String>,
) -> Result<crate::analysis::repo::ChatModelBrowse, String> {
    let repo = repo
        .filter(|value| !value.trim().is_empty())
        .or_else(|| crate::analysis::repo::derive_repo_id(&crate::fs::resolve_models().vlm.model_url))
        .ok_or("Enter a Hugging Face repo to browse")?;

    let client = reqwest::Client::builder()
        .user_agent("AgenticStory/0.1")
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;
    let mut browse = crate::analysis::repo::browse_chat_models_for(
        &client, &repo, VLM_N_PARALLEL, VLM_CTX, None, Some(&app),
    )
    .await?;
    if browse.projector.is_none() {
        return Err(format!(
            "{} has no vision projector (mmproj) file, so it can't describe images",
            browse.repo
        ));
    }
    browse.draft = None;

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "model_browse",
            format!("Prepared {} image-analysis model choices for {}", browse.options.len(), browse.repo),
        )
        .with_details(json!({
            "repo": browse.repo,
            "cache_status": browse.cache_status,
            "n_parallel": VLM_N_PARALLEL,
            "per_slot_ctx": VLM_CTX,
        })),
    );
    Ok(browse)
}

/// One image-analysis tier with its repo listing sized for this machine.
#[derive(Debug, Serialize)]
pub struct VlmTierBrowse {
    pub id: String,
    pub label: String,
    pub blurb: String,
    /// The repo's quants with fit verdicts (`None` when the listing failed).
    pub browse: Option<crate::analysis::repo::ChatModelBrowse>,
    pub error: Option<String>,
    /// Repo-relative path of the quant the fit estimator recommends here.
    pub recommended_path: Option<String>,
    /// That quant and the projector are both on disk.
    pub installed: bool,
    /// Image analysis is currently configured to a model from this repo.
    pub configured: bool,
    /// The tier to pre-select: the player's own model when it can do the job
    /// (`vlm_select::reusable_models`), else the largest whose recommended
    /// quant fits and that is not too slow for this machine
    /// (`registry::vlm_tier_too_slow`).
    pub recommended_tier: bool,
    /// `recommended_path` is a chat model the player already has: at most its
    /// image reader is left to download.
    pub uses_chat_model: bool,
}

/// Which tier to pre-select: the largest eligible one (its recommended quant
/// fits, and it is not too slow here); the first tier when none is (its
/// download is the smallest). Per tier in ladder order, small → large.
pub fn recommended_tier_index(eligible: &[bool]) -> usize {
    eligible.iter().rposition(|e| *e).unwrap_or(0)
}

/// The image-analysis tiers (`VLM_TIERS`), each browsed like
/// `browse_vlm_models` (one slot, 8K context, projector required) so the
/// launcher's offer and the Model Manager can show "this size, fits / won't
/// fit, downloaded" per tier and pre-select one (`recommended_tier_index`).
#[tauri::command]
pub async fn browse_vlm_tiers(app: AppHandle) -> Result<Vec<VlmTierBrowse>, String> {
    vlm_tiers_for_machine(&app).await
}

/// [`browse_vlm_tiers`] for in-process callers — "Download All Missing
/// Models" picks its image-analysis pair from the same ladder.
pub async fn vlm_tiers_for_machine(app: &AppHandle) -> Result<Vec<VlmTierBrowse>, String> {
    let client = reqwest::Client::builder()
        .user_agent("AgenticStory/0.1")
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;
    let reg = crate::fs::resolve_models();
    let in_use = vlm_select::effective_vlm_pair();
    let used_file = in_use.as_ref().map(|pair| basename(&pair.model));
    let used_repo = in_use
        .as_ref()
        .and_then(|pair| download::download_stamp_url(&pair.model_path))
        .and_then(|url| crate::analysis::repo::derive_repo_id(&url));
    let is_in_use = |browse: &crate::analysis::repo::ChatModelBrowse| {
        used_repo.as_deref() == Some(browse.repo.as_str())
            || browse.options.iter().any(|o| Some(basename(&o.path)) == used_file)
    };
    let local_models = vlm_select::local_models_with_fit();

    // The ladder: the built-in tiers, or the one family `vlm.repo` names in
    // models.yml (its quant still picked by fit).
    let family: Option<String> = reg.vlm.repo.as_deref().and_then(crate::analysis::repo::derive_repo_id);
    let mut ladder: Vec<(String, String, String, String)> = match &family {
        Some(repo) => vec![(
            "family".to_string(),
            crate::analysis::repo::display_name_for_repo(repo),
            repo.clone(),
            format!("Your models.yml family (vlm.repo: {repo}); the size is picked for your memory."),
        )],
        None => registry::VLM_TIERS
            .iter()
            .map(|t| (t.id.to_string(), t.label.to_string(), t.repo.to_string(), t.blurb.to_string()))
            .collect(),
    };

    let mut tiers = Vec::with_capacity(ladder.len());
    let mut eligible = Vec::with_capacity(ladder.len());
    let budget_kind = crate::llm::hardware::memory_budget().kind;
    for (id, label, repo, blurb) in &ladder {
        let listing = crate::analysis::repo::browse_chat_models_for(
            &client, repo, VLM_N_PARALLEL, VLM_CTX, None, Some(app),
        )
        .await;
        let (browse, error) = match listing {
            Ok(mut b) if b.projector.is_some() => {
                mark_local_reader(&mut b, local_models.iter().map(|(model, ..)| model));
                (Some(b), None)
            }
            Ok(b) => (None, Some(format!("{} has no vision projector (mmproj) file", b.repo))),
            Err(e) => (None, Some(e)),
        };
        let recommended = browse
            .as_ref()
            .and_then(|b| b.options.iter().find(|o| o.recommended).or_else(|| b.options.first()).cloned());
        let projector_installed = browse.as_ref().and_then(|b| b.projector.as_ref()).is_some_and(|p| p.installed);
        let installed = recommended.as_ref().is_some_and(|o| o.installed) && projector_installed;
        let configured = browse.as_ref().is_some_and(is_in_use);
        let uses_chat_model = recommended.as_ref().is_some_and(|o| {
            let file = basename(&o.path);
            local_models.iter().any(|(m, ..)| m.is_chat_model() && m.file_name() == file)
        });
        eligible.push(
            recommended.as_ref().is_some_and(|o| o.fit.verdict == crate::llm::fit::FitVerdict::Fits)
                && !registry::vlm_tier_too_slow(id, budget_kind),
        );
        tiers.push(VlmTierBrowse {
            id: id.clone(),
            label: label.clone(),
            blurb: blurb.clone(),
            browse,
            error,
            recommended_path: recommended.map(|o| o.path),
            installed,
            configured,
            recommended_tier: false,
            uses_chat_model,
        });
    }
    let mut pick = recommended_tier_index(&eligible);
    // A family named in models.yml is the player's own answer; otherwise a
    // model that is already here saves the whole download.
    if family.is_none() {
        let judged = local_models
            .iter()
            .filter(|(model, ..)| model.is_chat_model())
            .map(|(model, fit, too_slow)| (model.clone(), fit.verdict, *too_slow))
            .collect();
        for model in vlm_select::reusable_models(judged, pick > 0) {
            let option_path = |browse: &crate::analysis::repo::ChatModelBrowse| {
                browse
                    .options
                    .iter()
                    .find(|o| basename(&o.path) == model.file_name())
                    .map(|o| o.path.clone())
            };
            // One of the tiers: that row, pointed at the player's file.
            let row = tiers
                .iter()
                .enumerate()
                .find_map(|(index, tier)| Some((index, option_path(tier.browse.as_ref()?)?)));
            if let Some((index, path)) = row {
                let tier = &mut tiers[index];
                tier.installed =
                    tier.browse.as_ref().and_then(|b| b.projector.as_ref()).is_some_and(|p| p.installed);
                tier.recommended_path = Some(path);
                tier.uses_chat_model = true;
                pick = index;
                break;
            }
            // Another family: a row of its own, if its repo has a reader.
            let Some(repo) = model.repo() else { continue };
            let Ok(mut browse) = crate::analysis::repo::browse_chat_models_for(
                &client, &repo, VLM_N_PARALLEL, VLM_CTX, None, Some(app),
            )
            .await
            else {
                continue;
            };
            mark_local_reader(&mut browse, std::iter::once(&model));
            let (Some(reader), Some(path)) = (browse.projector.as_ref(), option_path(&browse)) else {
                continue;
            };
            let label = crate::analysis::repo::display_name_for_repo(&repo);
            let blurb = "The chat model you already have.".to_string();
            pick = tiers.len();
            tiers.push(VlmTierBrowse {
                id: "chat".to_string(),
                label: label.clone(),
                blurb: blurb.clone(),
                installed: reader.installed,
                configured: is_in_use(&browse),
                browse: Some(browse),
                error: None,
                recommended_path: Some(path),
                recommended_tier: false,
                uses_chat_model: true,
            });
            ladder.push(("chat".to_string(), label, repo, blurb));
            break;
        }
    }
    if let Some(t) = tiers.get_mut(pick) {
        t.recommended_tier = true;
    }
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "model_browse",
            format!(
                "Image-analysis tiers for this machine{}: {} recommended ({})",
                family.as_deref().map(|r| format!(" from models.yml family {r}")).unwrap_or_default(),
                tiers[pick].label,
                tiers.iter().map(|t| format!("{}: {}", t.id, t.recommended_path.as_deref().map(basename).unwrap_or_else(|| "unavailable".into()))).collect::<Vec<_>>().join(", ")
            ),
        )
        .with_details(json!({
            "family": family,
            "tiers": tiers.iter().zip(&ladder).map(|(t, (_, _, repo, _))| json!({
                "id": t.id, "repo": repo,
                "recommended": t.recommended_path, "installed": t.installed, "configured": t.configured,
                "fits": t.browse.as_ref().and_then(|b| b.options.iter().find(|o| o.recommended)).map(|o| format!("{:?}", o.fit.verdict)),
                "too_slow_here": registry::vlm_tier_too_slow(&t.id, budget_kind),
                "error": t.error,
            })).collect::<Vec<_>>(),
        })),
    );
    Ok(tiers)
}

/// An installed model's image reader may sit under another file name than the
/// one the browser would give it; the row must not offer it again.
fn mark_local_reader<'a>(
    browse: &mut crate::analysis::repo::ChatModelBrowse,
    mut models: impl Iterator<Item = &'a vlm_select::LocalVisionModel>,
) {
    let files: Vec<String> =
        browse.options.iter().filter(|o| o.installed).map(|o| basename(&o.path)).collect();
    let reader = models
        .find(|model| model.mmproj.is_some() && files.iter().any(|f| f == model.file_name()))
        .and_then(|model| model.mmproj.as_deref());
    if let (Some(projector), Some(reader)) = (browse.projector.as_mut(), reader) {
        projector.installed = true;
        projector.destination = basename(reader);
    }
}

/// An installed chat model that could describe images once its image reader
/// is downloaded.
#[derive(Debug, Serialize)]
pub struct VlmChatCandidate {
    pub name: String,
    /// Relative to `models/`.
    pub model_path: String,
    pub fit: crate::llm::fit::FitEstimate,
    pub projector: crate::analysis::repo::CompanionOption,
}

/// Installed chat models whose image reader is not on disk but is published
/// in the model's repo. A model from an unknown repo is left out: there is
/// nothing to offer for it.
#[tauri::command]
pub async fn list_vlm_chat_candidates(app: AppHandle) -> Result<Vec<VlmChatCandidate>, String> {
    let client = reqwest::Client::builder()
        .user_agent("AgenticStory/0.1")
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;
    let mut candidates = Vec::new();
    for (model, fit, _) in vlm_select::local_models_with_fit() {
        if model.mmproj.is_some() || !model.is_chat_model() {
            continue;
        }
        let Some(repo) = model.repo() else { continue };
        let browse = match crate::analysis::repo::browse_chat_models_for(
            &client, &repo, VLM_N_PARALLEL, VLM_CTX, None, Some(&app),
        )
        .await
        {
            Ok(browse) => browse,
            Err(e) => {
                log::warn!("No image reader listing for {}: {e}", model.relative);
                continue;
            }
        };
        if let Some(projector) = browse.projector.filter(|p| !p.installed) {
            candidates.push(VlmChatCandidate {
                name: derive_display_name(model.file_name().trim_end_matches(".gguf")),
                model_path: model.relative,
                fit,
                projector,
            });
        }
    }
    Ok(candidates)
}

fn basename(path: &str) -> String {
    path.rsplit(['/', '\\']).next().unwrap_or(path).to_string()
}

/// The "newer default available" offer and the old-files cleanup list.
#[tauri::command]
pub async fn get_model_upgrade_status() -> Result<VlmUpgradeStatus, String> {
    Ok(current_upgrade_status())
}

/// Keep the older default VLM the player already has instead of downloading
/// the new one — pinned in models.yml, so it's honored from now on.
#[tauri::command]
pub async fn keep_current_vlm_model(app: AppHandle) -> Result<(), String> {
    let offer = current_upgrade_status()
        .offer
        .ok_or("There is no newer default to decline")?;
    let old = registry::retired_vlm(&offer.retired_model_path, &offer.retired_mmproj_path)
        .ok_or("Unknown older model")?;
    let choice = VlmChoice {
        model_path: old.model_path.to_string(),
        mmproj_path: old.mmproj_path.to_string(),
        model_url: old.model_url.map(str::to_string).or_else(|| downloaded_from(old.model_path)),
        mmproj_url: old.mmproj_url.map(str::to_string).or_else(|| downloaded_from(old.mmproj_path)),
    };
    let message = format!("Kept {} as the image analysis model in models.yml", old.label);
    let details = json!({ "model_path": old.model_path, "mmproj_path": old.mmproj_path });
    save_models_choice(&app, &message, details, |cfg| registry::set_vlm_choice(cfg, Some(choice)))
}

/// Delete former default model files nothing uses any more. The list is
/// recomputed here, so a file that became referenced since the panel loaded
/// is never removed.
#[tauri::command]
pub async fn remove_retired_models(app: AppHandle) -> Result<u64, String> {
    let mut freed = 0;
    for file in current_upgrade_status().cleanup {
        let canonical = remove_model_file(&file.path)?;
        freed += file.size_bytes;
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(Category::DiskWrite, Severity::Safe, "model_delete",
                format!("Removed old default model file {}", file.path))
                .with_details(json!({ "path": canonical, "disk_operation": "delete", "bytes": file.size_bytes })),
        );
    }
    let _ = app.emit(MODELS_UPDATED_EVENT, ());
    Ok(freed)
}

#[cfg(test)]
mod tier_tests {
    use super::{is_registry_default_pair, missing_pair_files, recommended_tier_index};
    use crate::fs::model_registry as registry;

    /// The pre-selected tier is the largest whose recommended quant fits;
    /// with nothing fitting, the smallest download.
    #[test]
    fn recommended_tier_is_the_largest_that_fits() {
        assert_eq!(recommended_tier_index(&[true, true]), 1);
        assert_eq!(recommended_tier_index(&[true, false]), 0);
        assert_eq!(recommended_tier_index(&[false, true]), 1);
        assert_eq!(recommended_tier_index(&[false, false]), 0);
        assert_eq!(recommended_tier_index(&[]), 0);
    }

    /// RTX Spark: every tier fits a large carve-out, but the dense 31B is too
    /// slow in shared memory, so the 26B-A4B is the pick. A card keeps the 31B.
    #[test]
    fn rtx_spark_recommends_the_26b_not_the_dense_31b() {
        use crate::llm::hardware::BudgetKind;
        let pick = |kind| {
            let eligible: Vec<bool> =
                registry::VLM_TIERS.iter().map(|t| !registry::vlm_tier_too_slow(t.id, kind)).collect();
            registry::VLM_TIERS[recommended_tier_index(&eligible)].repo
        };
        assert_eq!(pick(BudgetKind::NvidiaUnified), "unsloth/gemma-4-26B-A4B-it-GGUF");
        assert_eq!(pick(BudgetKind::NvidiaDedicated), "unsloth/gemma-4-31B-it-GGUF");
    }

    /// Download All hands the registry its own default pair back (so it lands
    /// in `analysis/` and stores blank) and only pins a *different* quant.
    #[test]
    fn download_all_recognises_the_default_pair_by_name() {
        let model = registry::VLM_MODEL_PATH.rsplit('/').next().unwrap();
        let mmproj = registry::VLM_MMPROJ_PATH.rsplit('/').next().unwrap();
        assert!(is_registry_default_pair(model, mmproj));
        assert!(!is_registry_default_pair("gemma-4-E4B-it-UD-Q4_K_XL.gguf", mmproj));
        assert!(!is_registry_default_pair(model, "mmproj-gemma-4-26B-A4B-it-F16.gguf"));
    }

    /// A chat model that is already here needs only its image reader, whatever
    /// name the reader has on disk.
    #[test]
    fn a_chat_model_needs_only_its_image_reader() {
        use crate::analysis::repo::{test_support, ChatModelBrowse, CompanionOption};
        let fits = crate::llm::fit::FitVerdict::Fits;
        let mut browse = test_support::browse(
            "org/vision-GGUF",
            vec![test_support::option("org/vision-GGUF", "Q5_K_M", fits, 9)],
        );
        browse.options[0].installed = true;
        browse.projector = Some(CompanionOption {
            label: "F16".into(),
            path: "mmproj-F16.gguf".into(),
            url: "https://hf/mmproj-F16.gguf".into(),
            sha256: None,
            total_bytes: 1,
            destination: "mmproj-vision-F16.gguf".into(),
            installed: false,
            recommended: false,
        });
        let mut local = crate::analysis::vlm_select::LocalVisionModel {
            relative: "model-Q5_K_M.gguf".into(),
            path: "model-Q5_K_M.gguf".into(),
            size_bytes: 9,
            tuned: true,
            mmproj: None,
        };
        let to_fetch = |browse: &ChatModelBrowse| {
            let (option, reader) = (&browse.options[0], browse.projector.as_ref().unwrap());
            missing_pair_files(
                (&option.url, &option.path, option.installed),
                (&reader.url, &reader.destination, reader.installed),
            )
        };
        super::mark_local_reader(&mut browse, std::iter::once(&local));
        assert_eq!(
            to_fetch(&browse),
            vec![("https://hf/mmproj-F16.gguf".to_string(), "mmproj-vision-F16.gguf".to_string())]
        );

        local.mmproj = Some("readers/my-reader.gguf".into());
        super::mark_local_reader(&mut browse, std::iter::once(&local));
        assert!(to_fetch(&browse).is_empty());
        assert_eq!(browse.projector.unwrap().destination, "my-reader.gguf");
    }

    /// The 8 GB complaint: the recommended 4-bit model is fetched, and a
    /// projector already on disk from an earlier download is not re-fetched.
    #[test]
    fn download_all_fetches_only_the_missing_half_of_the_pair() {
        let model = ("https://hf/m/Q4.gguf", "gemma-4-E4B-it-UD-Q4_K_XL.gguf", false);
        let projector = ("https://hf/m/mmproj-F16.gguf", "mmproj-gemma-4-E4B-it-F16.gguf", true);
        assert_eq!(
            missing_pair_files(model, projector),
            vec![("https://hf/m/Q4.gguf".to_string(), "gemma-4-E4B-it-UD-Q4_K_XL.gguf".to_string())]
        );
        let both_missing = missing_pair_files(model, (projector.0, projector.1, false));
        assert_eq!(both_missing.len(), 2);
        assert!(missing_pair_files((model.0, model.1, true), projector).is_empty());
    }
}
