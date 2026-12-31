//! Model download engine with streaming, resume, and cancellation support.
//!
//! Downloads model files from URLs resolved by the model registry
//! (code defaults <- `models.yml`; see `fs::model_registry`), with:
//! - Resume via `.part` files and HTTP Range headers
//! - Progress events emitted every ~250ms, including while waiting for data
//! - AtomicBool cancellation
//! - Disk space checking before download
//! - Transparency logging with domain-based severity

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Instant, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::fs::get_paths;
use crate::fs::model_registry::resolve_models;
use crate::fs::settings::get_settings;
use crate::modules::load_story;
use crate::transparency::{Category, Severity, TransparencyEmitter, TransparencyLogEntry};

/// True for `*.huggingface.co` URLs — the only hosts an HF token is sent to.
pub(crate) fn is_huggingface_url(url: &str) -> bool {
    url.strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .and_then(|rest| rest.split('/').next())
        .map(|host| host == "huggingface.co" || host.ends_with(".huggingface.co"))
        .unwrap_or(false)
}

// ─── Types ──────────────────────────────────────────────────────────────

/// Download state for progress reporting.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum DownloadState {
    Queued,
    Downloading,
    Verifying,
    Complete,
    Failed,
    Cancelled,
}

/// Progress information emitted as a Tauri event.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadProgress {
    pub model_id: String,
    pub model_name: String,
    pub filename: String,
    pub file_index: u32,
    pub file_count: u32,
    /// File progress during transfer; checked bytes during verification.
    pub percent: f64,
    /// Transfer bytes plus resume baseline, or bytes checked while verifying.
    pub bytes_downloaded: u64,
    /// Expected final file size, or 0 while unknown; may differ from transfer bytes.
    pub bytes_total: u64,
    /// Network model bytes/sec; cache reads do not contribute. Zero while unavailable.
    pub speed: f64,
    pub state: DownloadState,
    pub error: Option<String>,
}

/// Model role identifier for download commands.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ModelRole {
    TextEmbedding,
    Vlm,
    Clip,
    ChatLlm,
}

/// Status of a single model role.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelRoleStatus {
    pub role: ModelRole,
    pub display_name: String,
    pub installed: bool,
    pub files: Vec<ModelFileStatus>,
}

/// Status of a single file within a model role.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelFileStatus {
    pub filename: String,
    pub path: String,
    pub exists: bool,
    pub size_bytes: u64,
    pub url: String,
    /// Download size, when the file comes from a built-in URL
    /// (`model_registry::known_download_bytes`). `None` for a custom URL:
    /// the size is then only known once the download starts.
    #[serde(default)]
    pub expected_bytes: Option<u64>,
}

/// Local GGUF that can be used for story/game chat.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalLlmModel {
    pub name: String,
    pub relative_path: String,
    pub path: String,
    pub size_bytes: u64,
    pub sha256: Option<String>,
    pub source_url: Option<String>,
    pub is_vlm: bool,
    /// What this machine's run history says about picking this model:
    /// `proven` / `refuted` / `unsupported` / `unknown`. Populated only when
    /// verdicts were asked for (`list_local_chat_models_cmd(include_verdicts)`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verdict: Option<String>,
    /// Fit estimate at story topology; same opt-in as `verdict`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit: Option<crate::llm::fit::FitEstimate>,
    /// Family label ("Gemma 4"), when the filename yields one; same opt-in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub family: Option<String>,
    /// A story has been played to its END on this model here; same opt-in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_story: Option<bool>,
}

/// Story model preflight status.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum StoryModelPreflightStatus {
    NoRequest,
    Override,
    Ready,
    MissingSafe,
    Unsafe,
    ShaMismatch,
    Error,
}

/// Result returned before story launch when a story requests an LLM.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoryModelPreflight {
    pub status: StoryModelPreflightStatus,
    pub story_id: String,
    pub requested_url: Option<String>,
    pub requested_sha256: Option<String>,
    pub inferred_filename: Option<String>,
    pub model_path: Option<String>,
    pub candidate_model: Option<LocalLlmModel>,
    pub local_models: Vec<LocalLlmModel>,
    pub unsafe_reason: Option<String>,
    pub message: Option<String>,
    /// Family the story asked for (`_llm_url`), e.g. "Gemma 4". `None` when the
    /// story requests nothing or the name is unrecognisable.
    pub requested_family: Option<String>,
    /// Family of the model that is actually about to load.
    pub resolved_family: Option<String>,
    /// Both families are known AND they differ — the player is about to play on
    /// a model lineage the author never tested. Never true when either side is
    /// unknown: "cannot compare" is not "mismatch".
    pub family_mismatch: bool,
    /// The player already answered the mismatch prompt for this request's
    /// family and asked not to be asked again. The choice is still reported
    /// (never silent).
    pub family_warning_suppressed: bool,
    /// Key this request files under in `family_model_prefs` — what "Don't ask
    /// again for {family} stories" writes, and what "Forget model choice"
    /// clears. `None` when the story requests nothing nameable.
    pub family_key: Option<String>,
    /// When the story named a repo rather than a file: that repo (`org/repo`),
    /// and the repo the size was chosen from — the same unless no size of
    /// the requested repo fits this machine and a smaller sibling of the
    /// family stood in (`model_registry::SMALL_SIBLING`). `None` for a
    /// file request, or when the repo could not be read.
    #[serde(default)]
    pub requested_repo: Option<String>,
    #[serde(default)]
    pub resolved_repo: Option<String>,
}

/// A story's repo request, resolved to one file for this machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RepoResolution {
    /// Download URL of the chosen quant.
    pub url: String,
    /// The repo the story named, normalized to `org/repo`.
    pub requested_repo: String,
    /// The repo the quant comes from: the requested one, or its smaller
    /// sibling when nothing in the requested one is recommendable here.
    pub resolved_repo: String,
}

/// The file a browse resolves to: the recommendation (the fallback's, when a
/// sibling stood in), else the first row that runs here at all, else the
/// first row — so a repo outside the sibling table still resolves to
/// something and the normal missing-model path explains it.
pub(crate) fn resolution_from(browse: &crate::analysis::repo::ChatModelBrowse) -> Option<RepoResolution> {
    use crate::llm::fit::FitVerdict;
    if let Some(option) = crate::analysis::repo::pick(browse) {
        let resolved_repo = browse
            .fallback
            .as_deref()
            .map(|fallback| fallback.repo.clone())
            .unwrap_or_else(|| browse.repo.clone());
        return Some(RepoResolution {
            url: option.url.clone(),
            requested_repo: browse.repo.clone(),
            resolved_repo,
        });
    }
    browse
        .options
        .iter()
        .find(|option| matches!(option.fit.verdict, FitVerdict::Fits | FitVerdict::FitsSpill))
        .or_else(|| browse.options.first())
        .map(|option| RepoResolution {
            url: option.url.clone(),
            requested_repo: browse.repo.clone(),
            resolved_repo: browse.repo.clone(),
        })
}

/// Verbose preflight progress event for debugging story model startup.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoryModelPreflightLog {
    pub story_id: String,
    pub stage: String,
    pub message: String,
    pub elapsed_ms: u128,
    pub details: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedModelSha {
    size_bytes: u64,
    modified_unix_secs: u64,
    sha256: String,
}

fn emit_story_model_preflight_log(
    app: Option<&AppHandle>,
    story_id: &str,
    started_at: Instant,
    stage: &str,
    message: impl Into<String>,
    details: Value,
) {
    let message = message.into();
    log::info!(
        "[story-model-preflight] story={} stage={} elapsed_ms={} message={} details={}",
        story_id,
        stage,
        started_at.elapsed().as_millis(),
        message,
        details
    );

    if let Some(app) = app {
        let _ = app.emit(
            "story-model-preflight-log",
            StoryModelPreflightLog {
                story_id: story_id.to_string(),
                stage: stage.to_string(),
                message,
                elapsed_ms: started_at.elapsed().as_millis(),
                details,
            },
        );
    }
}

// ─── URL Classification ────────────────────────────────────────────────

/// Known-safe download hosts (shown with yellow/info severity).
/// `xethub.hf.co` covers HF's xet CDN subdomains (cas-server., transfer.,
/// cas-bridge.) via the suffix match below.
const KNOWN_HOSTS: &[&str] = &[
    "huggingface.co",
    "cdn-lfs.huggingface.co",
    "xethub.hf.co",
    "civitai.com",
];

/// Classify a download URL's severity based on scheme and host.
/// HTTPS on known hosts gets `Info` (yellow), everything else gets `Warning` (red).
pub fn classify_download_url(url: &str) -> Severity {
    if let Ok(parsed) = url::Url::parse(url) {
        if parsed.scheme() != "https" {
            return Severity::Warning;
        }
        if let Some(host) = parsed.host_str() {
            for known in KNOWN_HOSTS {
                if host == *known || host.ends_with(&format!(".{}", known)) {
                    return Severity::Info;
                }
            }
        }
    }
    Severity::Warning
}

/// Extract the domain from a URL for display purposes.
pub fn extract_domain(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(String::from))
        .unwrap_or_else(|| "unknown".to_string())
}

/// Return None only when a URL is safe enough for automatic story-model download.
pub fn unsafe_download_reason(url: &str) -> Option<String> {
    let parsed = match url::Url::parse(url) {
        Ok(parsed) => parsed,
        Err(_) => return Some("URL is not valid".to_string()),
    };

    if parsed.scheme() != "https" {
        return Some("URL does not use HTTPS".to_string());
    }

    let Some(host) = parsed.host_str() else {
        return Some("URL has no host".to_string());
    };

    let allowlisted = KNOWN_HOSTS
        .iter()
        .any(|known| host == *known || host.ends_with(&format!(".{}", known)));
    if !allowlisted {
        return Some(format!("Host is not allowlisted: {}", host));
    }

    None
}

fn normalize_sha256(value: &str) -> Option<String> {
    let trimmed = value.trim().to_ascii_lowercase();
    if trimmed.len() == 64 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(trimmed)
    } else {
        None
    }
}

pub(crate) fn hex_bytes(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

/// Streaming SHA-256 for model download/verification — every production
/// checksum goes through this. Backed by ring, not sha2: ring detects the ARM
/// SHA2 instructions at runtime on Windows too (IsProcessorFeaturePresent),
/// while sha2's detection (cpufeatures) has no Windows-on-Arm path and hashes
/// in software there (~590 MB/s on RTX Spark). x86 SHA-NI and macOS/Linux ARM
/// are detected as before. Falls back to ring's portable code on CPUs without
/// the crypto extension.
#[derive(Clone)]
pub(crate) struct Sha256Hasher(ring::digest::Context);

impl Sha256Hasher {
    pub(crate) fn new() -> Self {
        Self(ring::digest::Context::new(&ring::digest::SHA256))
    }

    pub(crate) fn update(&mut self, data: &[u8]) {
        self.0.update(data);
    }

    /// Lowercase hex digest — the form manifests and checkpoints store.
    pub(crate) fn finish_hex(self) -> String {
        hex_bytes(self.0.finish().as_ref())
    }
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = std::fs::File::open(path)
        .map_err(|e| format!("Failed to open {}: {}", path.display(), e))?;
    let mut hasher = Sha256Hasher::new();
    let mut buf = [0u8; 1024 * 1024];

    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Failed to read {}: {}", path.display(), e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }

    Ok(hasher.finish_hex())
}

fn sha256_cache_path() -> PathBuf {
    get_paths().userdata.join("model_sha256_cache.json")
}

fn file_modified_unix_secs(metadata: &std::fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn load_sha256_cache() -> BTreeMap<String, CachedModelSha> {
    let path = sha256_cache_path();
    let Ok(content) = std::fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    serde_json::from_str(&content).unwrap_or_default()
}

fn save_sha256_cache(cache: &BTreeMap<String, CachedModelSha>) -> Result<(), String> {
    let path = sha256_cache_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create {}: {}", parent.display(), e))?;
    }
    let content = serde_json::to_string_pretty(cache)
        .map_err(|e| format!("Failed to serialize SHA cache: {}", e))?;
    std::fs::write(&path, content)
        .map_err(|e| format!("Failed to write {}: {}", path.display(), e))
}

fn cached_sha256_for_file(
    relative_path: &str,
    path: &Path,
    app: Option<&AppHandle>,
    story_id: &str,
    started_at: Instant,
) -> Result<Option<String>, String> {
    let metadata = std::fs::metadata(path)
        .map_err(|e| format!("Failed to stat {}: {}", path.display(), e))?;
    let size_bytes = metadata.len();
    let modified_unix_secs = file_modified_unix_secs(&metadata);
    let cache = load_sha256_cache();

    if let Some(entry) = cache.get(relative_path) {
        if crate::fs::stored_path::same_file_stamp(
            (entry.size_bytes, entry.modified_unix_secs as i64),
            (size_bytes, modified_unix_secs as i64),
        ) {
            emit_story_model_preflight_log(
                app,
                story_id,
                started_at,
                "sha_cache",
                "Using cached SHA256 for local model",
                json!({
                    "candidate": relative_path,
                    "size_bytes": size_bytes,
                    "modified_unix_secs": modified_unix_secs,
                    "sha256": entry.sha256,
                }),
            );
            return Ok(Some(entry.sha256.clone()));
        }
    }

    emit_story_model_preflight_log(
        app,
        story_id,
        started_at,
        "sha_cache",
        "No valid cached SHA256 for local model; skipping launch-time hash",
        json!({
            "candidate": relative_path,
            "size_bytes": size_bytes,
            "modified_unix_secs": modified_unix_secs,
        }),
    );

    Ok(None)
}

fn remember_sha256_for_file(relative_path: &str, path: &Path, sha256: &str) -> Result<(), String> {
    let metadata = std::fs::metadata(path)
        .map_err(|e| format!("Failed to stat {}: {}", path.display(), e))?;
    let mut cache = load_sha256_cache();
    cache.insert(
        relative_path.to_string(),
        CachedModelSha {
            size_bytes: metadata.len(),
            modified_unix_secs: file_modified_unix_secs(&metadata),
            sha256: sha256.to_string(),
        },
    );
    save_sha256_cache(&cache)
}

fn relative_model_path(path: &Path, models_dir: &Path) -> Option<String> {
    crate::fs::relative_normalized(path, models_dir)
}

/// Companion GGUFs — vision projectors and draft/MTP heads — are not chat
/// models on their own. Neither can hold a conversation, so offering them in
/// the model picker only produces garbage output.
///
/// The decision comes from GGUF metadata rather than the filename, because
/// publishers do not name these consistently: an unsloth repo ships its
/// projector as a bare `mmproj-F16.gguf` with no model name, and the same MTP
/// head appears both as `MTP/mtp-<model>-Q8_0.gguf` and as a top-level
/// `mtp-<model>.gguf`.
fn is_chat_selectable_gguf(path: &Path) -> bool {
    crate::llm::gguf::is_chat_selectable(path)
}

fn scan_chat_models_dir(
    dir: &Path,
    models_dir: &Path,
    include_hashes: bool,
    out: &mut Vec<LocalLlmModel>,
) -> Result<(), String> {
    if !dir.exists() {
        return Ok(());
    }

    for entry in
        std::fs::read_dir(dir).map_err(|e| format!("Failed to read {}: {}", dir.display(), e))?
    {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }

        if path.is_dir() {
            scan_chat_models_dir(&path, models_dir, include_hashes, out)?;
            continue;
        }

        if !is_chat_selectable_gguf(&path) {
            continue;
        }

        let Some(relative_path) = relative_model_path(&path, models_dir) else {
            continue;
        };
        let size_bytes = path.metadata().map(|m| m.len()).unwrap_or(0);
        let sha256 = if include_hashes {
            Some(sha256_file(&path)?)
        } else {
            None
        };

        out.push(LocalLlmModel {
            name: relative_path.clone(),
            relative_path: relative_path.clone(),
            path: path.display().to_string(),
            size_bytes,
            sha256,
            source_url: download_stamp_url(&path),
            is_vlm: relative_path.starts_with("analysis/"),
            verdict: None,
            fit: None,
            family: None,
            completed_story: None,
        });
    }

    Ok(())
}

pub fn list_local_chat_models(include_hashes: bool) -> Result<Vec<LocalLlmModel>, String> {
    let models_dir = get_paths().models.clone();
    let mut models = Vec::new();
    scan_chat_models_dir(&models_dir, &models_dir, include_hashes, &mut models)?;
    models.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(models)
}

/// As [`list_local_chat_models`], with each model's run-history verdict, fit
/// estimate at story topology, and family label filled in — what a picker
/// needs to say "proven on this machine" / "won't fit" / "not supported by
/// this engine version" instead of listing bare filenames. The verdict uses
/// selection semantics (an `ok` load from any engine build counts; see
/// `history::selection_verdict_for`), and the KV term comes from each file's
/// own header, read locally.
pub fn list_local_chat_models_with_verdicts() -> Result<Vec<LocalLlmModel>, String> {
    let mut models = list_local_chat_models(false)?;
    let settings = get_settings();
    let context = LocalFitContext::new(
        3 + settings.llm.max_character_slots.max(1),
        settings.llm.context_size,
    );
    // The draft heads on disk, read once: each model below pairs with the
    // smallest that matches it, as the launcher will.
    let draft_heads = if settings.llm.speculative_decoding.enabled()
        && context.budget.kind.is_dedicated()
    {
        local_draft_heads(&crate::fs::get_paths().models)
    } else {
        Vec::new()
    };

    for model in &mut models {
        let path = Path::new(&model.path);
        let filename = file_name_of(path);
        let draft = if draft_heads.is_empty() {
            None
        } else {
            crate::llm::gguf::read_model_identity(path)
                .ok()
                .and_then(|base| local_draft_for(&base, &draft_heads))
        };
        let (verdict, fit) = context.assess(path, model.size_bytes, draft);
        model.verdict = Some(
            match verdict {
                crate::llm::history::HistoryVerdict::Proven { .. } => "proven",
                crate::llm::history::HistoryVerdict::Refuted => "refuted",
                crate::llm::history::HistoryVerdict::Unsupported => "unsupported",
                crate::llm::history::HistoryVerdict::Unknown => "unknown",
            }
            .to_string(),
        );
        model.family = model_family(&filename).map(|f| f.label);
        model.completed_story = Some(crate::llm::history::has_completed_story(
            &filename,
            model.size_bytes,
        ));
        model.fit = Some(fit);
    }
    Ok(models)
}

fn file_name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// What judging installed models at one server topology needs, read once.
pub(crate) struct LocalFitContext {
    pub(crate) budget: crate::llm::hardware::MemoryBudget,
    n_parallel: u32,
    per_slot_ctx: u32,
    layers_pinned: bool,
    backend: String,
    build: String,
    runs: Vec<crate::llm::history::EngineRun>,
    band: crate::llm::history::SizeBand,
}

impl LocalFitContext {
    pub(crate) fn new(n_parallel: u32, per_slot_ctx: u32) -> Self {
        let budget = crate::llm::hardware::memory_budget();
        let backend = budget.history_backend();
        let runs = crate::llm::history::load_runs();
        let band = crate::llm::history::size_band_in(&runs, &backend, budget.kind.is_dedicated());
        Self {
            n_parallel,
            per_slot_ctx,
            layers_pinned: get_settings().llm.gpu_layers >= 0,
            build: crate::llm::history::effective_llama_version(),
            budget,
            backend,
            runs,
            band,
        }
    }

    /// The run history's verdict on an installed model, and its fit.
    pub(crate) fn assess(
        &self,
        path: &Path,
        size_bytes: u64,
        draft: Option<crate::llm::fit::DraftFit>,
    ) -> (crate::llm::history::HistoryVerdict, crate::llm::fit::FitEstimate) {
        let verdict = crate::llm::history::selection_verdict_in(
            &self.runs,
            &file_name_of(path),
            size_bytes,
            &self.backend,
            &self.build,
            self.n_parallel,
            self.per_slot_ctx,
        );
        let geometry = crate::llm::gguf::read_kv_geometry(path).ok();
        let fit = crate::llm::fit::assess(
            &crate::llm::fit::FitInputs {
                weights_bytes: size_bytes,
                kv_bytes_per_slot: geometry
                    .as_ref()
                    .map(|g| g.kv_cache_bytes(self.per_slot_ctx, crate::llm::LLAMA_BATCH_SIZE)),
                per_slot_ctx: self.per_slot_ctx,
                n_parallel: self.n_parallel,
                budget: &self.budget,
                moe: geometry.as_ref().is_some_and(|g| g.is_moe()),
                // The file is here, so its tensor table gives the split
                // exactly — only worth reading where a card makes it matter.
                split: self
                    .budget
                    .kind
                    .is_dedicated()
                    .then(|| crate::llm::gguf::weight_split_cached(path, size_bytes))
                    .flatten(),
                layers_pinned: self.layers_pinned,
                block_count: geometry.as_ref().map(|g| g.block_count),
                draft,
            },
            verdict,
            &self.band,
        );
        (verdict, fit)
    }
}

/// Every speculative-decoding head under `models/`, with its size — read once
/// so that pairing N models costs N header reads, not N × files.
fn local_draft_heads(models_dir: &Path) -> Vec<(crate::llm::gguf::GgufIdentity, u64)> {
    use crate::llm::gguf::{classify, has_gguf_extension, read_model_identity, GgufRole};
    crate::fs::walk_files(models_dir)
        .into_iter()
        .filter(|file| has_gguf_extension(&file.path))
        .filter_map(|file| {
            let id = read_model_identity(&file.path).ok()?;
            (classify(&id) == GgufRole::Draft).then(|| {
                let size = std::fs::metadata(&file.path).map(|m| m.len()).unwrap_or(0);
                (id, size)
            })
        })
        .collect()
}

/// The smallest local head that pairs with `base`, as `gguf::find_draft_for`
/// would choose it, sized for the fit estimate.
fn local_draft_for(
    base: &crate::llm::gguf::GgufIdentity,
    heads: &[(crate::llm::gguf::GgufIdentity, u64)],
) -> Option<crate::llm::fit::DraftFit> {
    use crate::llm::gguf::{classify, draft_pairs_with, GgufRole};
    if classify(base) != GgufRole::Chat {
        return None;
    }
    heads
        .iter()
        .filter(|(head, _)| draft_pairs_with(head, base))
        .map(|(_, size)| *size)
        .filter(|size| *size > 0)
        .min()
        .map(crate::llm::fit::DraftFit::from_file_bytes)
}

/// Turn a story's repo URL into the concrete file this machine should run.
///
/// The recommendation is the browser's: the widest quantization up to six
/// bits that fits the card, else that spills comfortably — and when the
/// requested repo has none, the same from the family's smaller sibling.
/// Cached metadata resolves offline; network is used only for missing or
/// expired listings and missing headers.
async fn resolve_repo_request(url: &str, app: Option<&AppHandle>) -> Result<RepoResolution, String> {
    let settings = get_settings();
    let n_parallel = 3 + settings.llm.max_character_slots.max(1);

    // Short timeout: this sits on the Play press. The tree cache answers most
    // launches locally; when it can't, a slow connection should degrade to
    // the missing-model dialog rather than hang the button.
    let client = reqwest::Client::builder()
        .user_agent("AgenticStory/0.1")
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;

    let browse = crate::analysis::repo::browse_chat_models_with_fallback(
        &client,
        url,
        n_parallel,
        settings.llm.context_size,
        None,
        app,
    )
    .await?;

    resolution_from(&browse).ok_or_else(|| format!("{} lists no chat models", browse.repo))
}

pub(crate) fn infer_filename_from_url(raw_url: &str) -> Option<String> {
    let parsed = url::Url::parse(raw_url).ok()?;
    let filename = parsed
        .path_segments()?
        .filter(|segment| !segment.is_empty())
        .next_back()?;
    let decoded = filename.replace("%20", " ");
    if decoded.ends_with(".gguf") && !decoded.contains('/') && !decoded.contains('\\') {
        Some(decoded)
    } else {
        None
    }
}

// ─── Model family identification ─────────────────────────────────────────

/// Families we can name confidently, longest-first so `mixtral` is not read as
/// `mistral` and `smollm` is not read as `llama`. Matching is a substring test
/// on the lowercased filename, which is what actually survives the wild variety
/// of GGUF naming (`Meta-Llama-3.1-8B-Instruct-Q4_K_M`, `qwen3-8b-q4_k_m`,
/// `gemma-4-26B-A4B-it-UD-Q6_K`).
const KNOWN_MODEL_FAMILIES: &[(&str, &str)] = &[
    ("nemotron", "Nemotron"),
    ("deepseek", "DeepSeek"),
    ("magistral", "Magistral"),
    ("ministral", "Ministral"),
    ("internlm", "InternLM"),
    ("stablelm", "StableLM"),
    ("minicpm", "MiniCPM"),
    ("mixtral", "Mixtral"),
    ("mistral", "Mistral"),
    ("granite", "Granite"),
    ("smollm", "SmolLM"),
    ("command-r", "Command R"),
    ("gpt-oss", "GPT-OSS"),
    ("exaone", "EXAONE"),
    ("hermes", "Hermes"),
    ("falcon", "Falcon"),
    ("gemma", "Gemma"),
    ("llama", "Llama"),
    ("solar", "Solar"),
    ("qwen", "Qwen"),
    ("olmo", "OLMo"),
    ("kimi", "Kimi"),
    ("phi", "Phi"),
    ("glm", "GLM"),
    ("aya", "Aya"),
    ("yi-", "Yi"),
];

/// A model's lineage: `key` for comparison, `label` for the player.
#[derive(Debug, Clone, PartialEq)]
pub struct ModelFamily {
    pub key: String,
    pub label: String,
}

/// Tokens that end the family name in the fallback heuristic — parameter counts
/// (`8b`, `8x7b`, `e4b`, `a4b`), quants (`q4`, `iq3`, `f16`), and the usual
/// trailing role words.
fn is_family_stop_token(token: &str) -> bool {
    if token.is_empty() {
        return true;
    }
    let byte = token.as_bytes();
    // 8b / 3.8b / 8x7b / e4b / a4b
    if token.ends_with('b') && token[..token.len() - 1].chars().any(|c| c.is_ascii_digit()) {
        return true;
    }
    // q4, q5_k, iq3, f16, bf16
    if (byte[0] == b'q' || token.starts_with("iq") || token.starts_with('f') || token.starts_with("bf"))
        && token.chars().any(|c| c.is_ascii_digit())
    {
        return true;
    }
    matches!(
        token,
        "it" | "instruct" | "chat" | "base" | "gguf" | "ud" | "abliterated" | "uncensored"
    )
}

/// Identify a model's family from a filename or download URL.
///
/// Used to tell the player "this story wants Gemma 4, you are loading Qwen3"
/// before a mismatch shows up as a character speaking in the wrong register or
/// a chat template that does not fit. Returns `None` when nothing recognisable
/// is left, which callers must treat as "cannot compare" — never as a mismatch.
pub fn model_family(name_or_url: &str) -> Option<ModelFamily> {
    let base = name_or_url
        .rsplit(['/', '\\'])
        .find(|segment| !segment.is_empty())?
        .to_ascii_lowercase();
    let base = base.strip_suffix(".gguf").unwrap_or(&base).to_string();
    if base.is_empty() {
        return None;
    }

    for (needle, label) in KNOWN_MODEL_FAMILIES {
        let Some(at) = base.find(needle) else {
            continue;
        };
        // A version glued to or hyphenated after the family name is part of the
        // identity: Gemma 3 and Gemma 4 are not interchangeable.
        let rest = &base[at + needle.len()..];
        let version: String = rest
            .trim_start_matches(['-', '_', '.', 'v'])
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.')
            .collect();
        let version = version.trim_end_matches('.').to_string();
        return Some(if version.is_empty() {
            ModelFamily {
                key: needle.trim_end_matches('-').to_string(),
                label: label.to_string(),
            }
        } else {
            ModelFamily {
                key: format!("{}-{}", needle.trim_end_matches('-'), version),
                label: format!("{label} {version}"),
            }
        });
    }

    // Unknown vendor: keep the leading tokens up to the first size/quant marker.
    let head: Vec<&str> = base
        .split(['-', '_'])
        .take_while(|token| !is_family_stop_token(token))
        .collect();
    if head.is_empty() {
        return None;
    }
    let key = head.join("-");
    Some(ModelFamily {
        label: key.clone(),
        key,
    })
}

/// Do these two families warrant warning the player?
///
/// Only when BOTH are identified and they differ. An unidentified name means
/// "cannot compare", which must never be reported as a mismatch — a false
/// prompt on every launch of a story with an unusual filename would train
/// players to click through the one that matters.
fn families_conflict(requested: Option<&ModelFamily>, resolved: Option<&ModelFamily>) -> bool {
    match (requested, resolved) {
        (Some(requested), Some(resolved)) => requested.key != resolved.key,
        _ => false,
    }
}

/// The key a model request files under in `family_model_prefs`.
///
/// The family key (`gemma-4`) when the name yields one; the repo id
/// (`repo:unsloth/gemma-4-26B-A4B-it-GGUF`) when it does not but the URL
/// names a repo; the normalized URL as a last resort. Both the launch
/// preflight and the story-card context menu derive it through this one
/// function from the same inputs — a pref written under one caller's key
/// must be found under the other's.
pub(crate) fn family_pref_key(
    requested_url: Option<&str>,
    inferred_filename: Option<&str>,
) -> Option<String> {
    let name = inferred_filename.or(requested_url)?;
    if let Some(family) = model_family(name) {
        return Some(family.key);
    }
    if let Some(repo) = requested_url.and_then(crate::analysis::repo::derive_repo_id) {
        return Some(format!("repo:{repo}"));
    }
    requested_url.map(|url| format!("url:{url}"))
}

/// The parameter-count token in a model name — `26b`, `12b`, `3.8b`, `e4b`,
/// `8x7b` — lowercased. `model_family` already captures the version
/// (`gemma-4`), but not the size, and a 12B is not a substitute for a 26B the
/// way a different quant is. `None` means the name carries no size at all,
/// which callers treat as "cannot compare", same as family identification.
fn param_size_token(name_or_url: &str) -> Option<String> {
    let base = name_or_url
        .rsplit(['/', '\\'])
        .find(|segment| !segment.is_empty())?
        .to_ascii_lowercase();
    base.split(['-', '_', '.'])
        .find(|token| {
            let Some(body) = token.strip_suffix('b') else {
                return false;
            };
            // Optional single letter prefix (e4b, a4b), then digits with an
            // optional `x` for MoE counts (8x7b). Purely numeric quant tails
            // like `q8` never end in `b`, so they cannot collide here.
            let body = if body.starts_with(|c: char| c.is_ascii_alphabetic()) {
                &body[1..]
            } else {
                body
            };
            !body.is_empty() && body.chars().all(|c| c.is_ascii_digit() || c == 'x')
        })
        .map(str::to_string)
}

/// A local model of the story's own lineage that this machine has already run
/// successfully — the "known good, don't ask" launch match.
///
/// Same lineage means the download stamp names the same HF repo (strongest),
/// or the filename yields the same family AND the same parameter-size token
/// (so a proven 12B never silently stands in for a requested 26B). The match
/// must be Proven in run history — an `Ok` load at this topology or heavier,
/// on this backend, from any engine build (`selection_verdict_for`) — and
/// carry at least as many bits per weight as the story's reference quant, so
/// auto-play never hands the player a quality downgrade without asking. When
/// the story names only a repo and the reference quant is unknowable
/// (offline), any proven quant of that lineage qualifies.
///
/// Preference among matches: the player's default model, then the largest
/// file.
fn proven_same_family_match(
    requested_url: Option<&str>,
    inferred_filename: Option<&str>,
    local_models: &[LocalLlmModel],
    default_model_path: Option<&str>,
) -> Option<LocalLlmModel> {
    let settings = get_settings();
    let backend = crate::llm::hardware::memory_budget().history_backend();

    proven_same_family_match_in(
        requested_url,
        inferred_filename,
        local_models,
        default_model_path,
        &crate::llm::history::load_runs(),
        &backend,
        &crate::llm::history::effective_llama_version(),
        3 + settings.llm.max_character_slots.max(1),
        settings.llm.context_size,
        &|path| download_stamp_url(path),
    )
}

/// [`proven_same_family_match`] with the machine's state passed in, so every
/// rule is testable without a settings file, a history file, or stamps on
/// disk.
#[allow(clippy::too_many_arguments)]
fn proven_same_family_match_in(
    requested_url: Option<&str>,
    inferred_filename: Option<&str>,
    local_models: &[LocalLlmModel],
    default_model_path: Option<&str>,
    runs: &[crate::llm::history::EngineRun],
    backend: &str,
    current_build: &str,
    n_parallel: u32,
    per_slot_ctx: u32,
    stamp_url_for: &dyn Fn(&Path) -> Option<String>,
) -> Option<LocalLlmModel> {
    let requested_name = inferred_filename.or(requested_url)?;
    let requested_repo = requested_url.and_then(crate::analysis::repo::derive_repo_id);
    let requested_family = model_family(requested_name);
    let requested_size = param_size_token(requested_name);
    let requested_bits = inferred_filename.and_then(crate::analysis::repo::bits_per_weight);

    let default_filename = default_model_path
        .and_then(|p| Path::new(p).file_name())
        .map(|n| n.to_string_lossy().to_string());

    let mut candidates: Vec<&LocalLlmModel> = Vec::new();
    for model in local_models.iter().filter(|m| !m.is_vlm) {
        let filename = Path::new(&model.relative_path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| model.relative_path.clone());

        // A stamp naming the story's own repo settles identity outright. A
        // different or missing stamp falls back to the name — two quantizers
        // publish the same lineage under different repos — where family AND
        // size must both agree (unknown size on both sides is agreement;
        // unknown on one side is not comparable, so no match). Family alone
        // is not enough: a proven 12B is not a substitute for a 26B the way
        // a different quant is.
        let stamp_match = requested_repo.as_deref().is_some_and(|requested| {
            stamp_url_for(Path::new(&model.path))
                .as_deref()
                .and_then(crate::analysis::repo::derive_repo_id)
                .is_some_and(|local| local == requested)
        });
        let name_match = requested_family.as_ref().is_some_and(|requested| {
            model_family(&filename).is_some_and(|local| local.key == requested.key)
        }) && requested_size == param_size_token(&filename);
        if !stamp_match && !name_match {
            continue;
        }

        // The author's reference quant is the floor: equal or higher bits
        // auto-plays, lower elects. An unparseable local quant cannot claim
        // to be higher.
        let acceptable_quant = match requested_bits {
            Some(requested) => crate::analysis::repo::bits_per_weight(&filename)
                .is_some_and(|local| local >= requested),
            None => true,
        };
        if !acceptable_quant {
            continue;
        }

        let verdict = crate::llm::history::selection_verdict_in(
            runs,
            &filename,
            model.size_bytes,
            backend,
            current_build,
            n_parallel,
            per_slot_ctx,
        );
        if matches!(verdict, crate::llm::history::HistoryVerdict::Proven { .. }) {
            candidates.push(model);
        }
    }

    candidates
        .iter()
        .find(|model| {
            default_filename.as_deref().is_some_and(|default| {
                Path::new(&model.relative_path)
                    .file_name()
                    .map(|n| n.to_string_lossy() == default)
                    .unwrap_or(false)
            })
        })
        .or_else(|| candidates.iter().max_by_key(|model| model.size_bytes))
        .map(|model| (*model).clone())
}

fn story_model_preflight_response(
    status: StoryModelPreflightStatus,
    story_id: String,
    requested_url: Option<String>,
    requested_sha256: Option<String>,
    inferred_filename: Option<String>,
    model_path: Option<String>,
    candidate_model: Option<LocalLlmModel>,
    local_models: Vec<LocalLlmModel>,
    unsafe_reason: Option<String>,
    message: Option<String>,
) -> StoryModelPreflight {
    // Family comparison lives here so it holds for EVERY status without each
    // early return having to remember it. `model_path` is the model actually
    // about to load, so statuses that still need a user choice (missing_safe,
    // unsafe, sha_mismatch) leave it None and never report a mismatch — their
    // own dialog is already asking.
    let requested_family = inferred_filename
        .as_deref()
        .or(requested_url.as_deref())
        .and_then(model_family);
    let resolved_family = model_path.as_deref().and_then(model_family);
    let family_mismatch = families_conflict(requested_family.as_ref(), resolved_family.as_ref());
    // "Already answered": this story has a remembered choice, so no dialog
    // second-guesses it. `family_key` stays informational (badge copy).
    let family_key = family_pref_key(requested_url.as_deref(), inferred_filename.as_deref());
    let family_warning_suppressed = get_settings()
        .llm
        .story_model_prefs
        .contains_key(&story_id);

    StoryModelPreflight {
        status,
        story_id,
        requested_url,
        requested_sha256,
        inferred_filename,
        model_path,
        candidate_model,
        local_models,
        unsafe_reason,
        message,
        requested_family: requested_family.map(|f| f.label),
        resolved_family: resolved_family.map(|f| f.label),
        family_mismatch,
        family_warning_suppressed,
        family_key,
        // Filled in by `preflight_story_model_with_app` once the steps
        // return — the resolution is made partway through them.
        requested_repo: None,
        resolved_repo: None,
    }
}

/// What a story asks for, cheaply: a metadata parse with no network and no
/// model scans. Feeds the story-card context menu, which needs the family
/// label and whether this story has a remembered choice before any preflight
/// has run.
#[derive(Debug, Clone, Serialize)]
pub struct StoryModelRequestInfo {
    pub requested_url: Option<String>,
    pub family_key: Option<String>,
    pub family_label: Option<String>,
    pub has_favorite: bool,
    pub favorite_model_path: Option<String>,
    /// The choice was recorded automatically after a first proven run, not
    /// by the player ticking "Don't ask again" — copy should say so.
    pub favorite_implicit: bool,
}

pub fn story_model_request_info(story_id: &str) -> Result<StoryModelRequestInfo, String> {
    let paths = get_paths();
    let story = load_story(&paths.stories.join(story_id))?;
    let requested_url = story.metadata.llm_url.clone();
    let inferred = requested_url.as_deref().and_then(infer_filename_from_url);
    let family_key = family_pref_key(requested_url.as_deref(), inferred.as_deref());
    let family_label = inferred
        .as_deref()
        .or(requested_url.as_deref())
        .and_then(model_family)
        .map(|f| f.label);
    let favorite = get_settings().llm.story_model_prefs.get(story_id).cloned();
    Ok(StoryModelRequestInfo {
        requested_url,
        family_key,
        family_label,
        has_favorite: favorite.is_some(),
        favorite_model_path: favorite.as_ref().map(|p| p.model_path.clone()),
        favorite_implicit: favorite.map(|p| p.implicit).unwrap_or(false),
    })
}

pub async fn preflight_story_model(story_id: &str) -> StoryModelPreflight {
    preflight_story_model_with_app(story_id, None).await
}

/// Async because a story may name a repo rather than a file, and choosing the
/// right size from it means asking Hugging Face what sizes exist.
pub async fn preflight_story_model_with_app(
    story_id: &str,
    app: Option<&AppHandle>,
) -> StoryModelPreflight {
    // The repo resolution happens partway through the steps and every step
    // may return; it is collected here and stamped on whatever came back.
    let mut resolution = None;
    let mut preflight = preflight_story_model_steps(story_id, app, &mut resolution).await;
    if let Some(resolution) = resolution {
        preflight.requested_repo = Some(resolution.requested_repo);
        preflight.resolved_repo = Some(resolution.resolved_repo);
    }
    preflight
}

async fn preflight_story_model_steps(
    story_id: &str,
    app: Option<&AppHandle>,
    resolution: &mut Option<RepoResolution>,
) -> StoryModelPreflight {
    let started_at = Instant::now();
    emit_story_model_preflight_log(
        app,
        story_id,
        started_at,
        "start",
        "Starting story model preflight",
        json!({}),
    );

    let settings = get_settings();
    let paths = get_paths();
    emit_story_model_preflight_log(
        app,
        story_id,
        started_at,
        "settings",
        "Loaded settings and app paths",
        json!({
            "override_model": settings.llm.story_override_path,
            "models_dir": paths.models,
        }),
    );

    let local_models = list_local_chat_models(false).unwrap_or_default();
    emit_story_model_preflight_log(
        app,
        story_id,
        started_at,
        "local_catalog",
        "Listed local chat-selectable GGUF models without hashes",
        json!({
            "local_model_count": local_models.len(),
            "local_models": local_models.iter().map(|model| &model.relative_path).collect::<Vec<_>>(),
        }),
    );

    // Story metadata is loaded BEFORE the override branches: an override that
    // silently discards the author's request is exactly the case the
    // family-mismatch prompt exists to catch, and it can only be detected if we
    // know what the story asked for. A story that fails to load has no playable
    // content at all, so its error wins over any override.
    let story_dir = paths.stories.join(story_id);
    emit_story_model_preflight_log(
        app,
        story_id,
        started_at,
        "load_story",
        "Loading story metadata",
        json!({
            "story_dir": story_dir,
        }),
    );
    let story = match load_story(&story_dir) {
        Ok(story) => {
            emit_story_model_preflight_log(
                app,
                story_id,
                started_at,
                "load_story",
                "Loaded story metadata",
                json!({
                    "title": story.metadata.title,
                    "llm_url": story.metadata.llm_url,
                    "llm_sha256": story.metadata.llm_sha256,
                }),
            );
            story
        }
        Err(e) => {
            emit_story_model_preflight_log(
                app,
                story_id,
                started_at,
                "error",
                "Failed to load story metadata",
                json!({ "error": e }),
            );
            return story_model_preflight_response(
                StoryModelPreflightStatus::Error,
                story_id.to_string(),
                None,
                None,
                None,
                None,
                None,
                local_models,
                None,
                Some(e),
            );
        }
    };

    let authored_url = story.metadata.llm_url.clone();

    // A story may name a **repo** instead of a file, which is the better thing
    // for it to do: the author picks the model family, and the size is chosen
    // for whoever is playing rather than for whoever wrote it. Resolving it to
    // a concrete quant here means everything downstream — filename inference,
    // SHA comparison, family matching, download — is unchanged.
    let mut requested_url = authored_url.clone();
    if let Some(url) = authored_url
        .as_deref()
        .filter(|url| infer_filename_from_url(url).is_none())
    {
        match resolve_repo_request(url, app).await {
            Ok(resolved) => {
                emit_story_model_preflight_log(
                    app,
                    story_id,
                    started_at,
                    "repo",
                    "Chose a size from the repo the story named",
                    json!({
                        "repo_url": url,
                        "requested_repo": resolved.requested_repo,
                        "resolved_repo": resolved.resolved_repo,
                        "resolved_url": resolved.url,
                    }),
                );
                if resolved.resolved_repo != resolved.requested_repo {
                    emit_story_model_preflight_log(
                        app,
                        story_id,
                        started_at,
                        "repo_fallback",
                        &format!(
                            "No size of {} fits this machine; choosing from {} instead",
                            resolved.requested_repo, resolved.resolved_repo
                        ),
                        json!({
                            "requested_repo": resolved.requested_repo,
                            "resolved_repo": resolved.resolved_repo,
                            "resolved_url": resolved.url,
                        }),
                    );
                }
                requested_url = Some(resolved.url.clone());
                *resolution = Some(resolved);
            }
            // Offline, or not a repo at all. Keep the authored URL so the
            // normal "unsafe / cannot infer filename" reporting explains
            // it, rather than inventing a different failure here.
            Err(e) => {
                emit_story_model_preflight_log(
                    app,
                    story_id,
                    started_at,
                    "repo",
                    "Could not read the repo the story named",
                    json!({ "repo_url": url, "error": e }),
                );
            }
        }
    }

    let requested_sha256 = story
        .metadata
        .llm_sha256
        .as_deref()
        .and_then(normalize_sha256);
    emit_story_model_preflight_log(
        app,
        story_id,
        started_at,
        "metadata",
        "Parsed story LLM metadata",
        json!({
            "requested_url": requested_url,
            "requested_sha256": requested_sha256,
        }),
    );

    // Computed before the override branches so every response can report which
    // family the story asked for, even when the player's own model wins.
    let inferred_filename = requested_url.as_deref().and_then(infer_filename_from_url);
    emit_story_model_preflight_log(
        app,
        story_id,
        started_at,
        "filename",
        "Inferred model filename from URL",
        json!({
            "inferred_filename": inferred_filename,
        }),
    );

    // This story's remembered choice ("don't ask again for this story") is
    // the most specific user intent there is — it outranks the global
    // override, and being explicit intent it also skips the proven bar. A
    // choice whose file has since been deleted is dropped (so the election
    // comes back); one the engine has since refuted or cannot read falls
    // through to the normal prompts rather than auto-playing into a known
    // failure.
    let favorite = settings.llm.story_model_prefs.get(story_id).cloned();
    if let Some(pref) = favorite {
        let full_path = resolve_model_path(&pref.model_path, &paths.models);
        if !full_path.exists() {
            emit_story_model_preflight_log(
                app,
                story_id,
                started_at,
                "story_pref",
                "Remembered model file is gone — dropping the choice",
                json!({ "model_path": pref.model_path }),
            );
            let story_key = story_id.to_string();
            let _ = crate::fs::update_settings(|s| {
                s.llm.story_model_prefs.remove(&story_key);
            });
        } else {
            let filename = full_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| pref.model_path.clone());
            let size_bytes = full_path.metadata().map(|m| m.len()).unwrap_or(0);
            let backend = crate::llm::hardware::memory_budget().history_backend();
            let verdict = crate::llm::history::selection_verdict_for(
                &filename,
                size_bytes,
                &backend,
                3 + settings.llm.max_character_slots.max(1),
                settings.llm.context_size,
            );
            if matches!(
                verdict,
                crate::llm::history::HistoryVerdict::Refuted
                    | crate::llm::history::HistoryVerdict::Unsupported
            ) {
                emit_story_model_preflight_log(
                    app,
                    story_id,
                    started_at,
                    "story_pref",
                    "Remembered model has since failed here — asking again",
                    json!({ "model_path": pref.model_path }),
                );
            } else {
                emit_story_model_preflight_log(
                    app,
                    story_id,
                    started_at,
                    "story_pref",
                    "Using the remembered model choice for this story",
                    json!({
                        "model_path": pref.model_path,
                        "implicit": pref.implicit,
                        "requested_url": requested_url,
                    }),
                );
                return story_model_preflight_response(
                    StoryModelPreflightStatus::Override,
                    story_id.to_string(),
                    requested_url,
                    requested_sha256,
                    inferred_filename,
                    Some(pref.model_path.clone()),
                    None,
                    local_models,
                    None,
                    Some(format!(
                        "Using your saved model choice for this story: {}",
                        pref.model_path
                    )),
                );
            }
        }
    }

    if let Some(override_path) = settings.llm.story_override_path.as_deref() {
        let full_path = resolve_model_path(override_path, &paths.models);
        emit_story_model_preflight_log(
            app,
            story_id,
            started_at,
            "override",
            "Always override stories with is configured",
            json!({
                "override_path": override_path,
                "full_path": full_path,
                "exists": full_path.exists(),
                "requested_url": requested_url,
            }),
        );
        if full_path.exists() {
            return story_model_preflight_response(
                StoryModelPreflightStatus::Override,
                story_id.to_string(),
                requested_url,
                requested_sha256,
                inferred_filename,
                Some(override_path.to_string()),
                None,
                local_models,
                None,
                None,
            );
        }

        return story_model_preflight_response(
            StoryModelPreflightStatus::Error,
            story_id.to_string(),
            requested_url,
            requested_sha256,
            inferred_filename,
            None,
            None,
            local_models,
            None,
            Some(format!(
                "Always override model not found: {}",
                full_path.display()
            )),
        );
    }

    if requested_url.is_none() && requested_sha256.is_none() {
        emit_story_model_preflight_log(
            app,
            story_id,
            started_at,
            "no_request",
            "Story does not request an LLM",
            json!({}),
        );
        return story_model_preflight_response(
            StoryModelPreflightStatus::NoRequest,
            story_id.to_string(),
            None,
            None,
            None,
            None,
            None,
            local_models,
            None,
            None,
        );
    }

    if inferred_filename
        .as_deref()
        .map(|name| name.to_ascii_lowercase().starts_with("mmproj-"))
        .unwrap_or(false)
    {
        return story_model_preflight_response(
            StoryModelPreflightStatus::Error,
            story_id.to_string(),
            requested_url,
            requested_sha256,
            inferred_filename,
            None,
            None,
            local_models,
            None,
            Some(
                "Story LLM URL points at a vision projector (mmproj), not a chat model".to_string(),
            ),
        );
    }

    if let Some(expected_sha) = requested_sha256.as_deref() {
        emit_story_model_preflight_log(
            app,
            story_id,
            started_at,
            "sha",
            "Story provides SHA256; checking filename candidate and cached hash only",
            json!({
                "expected_sha256": expected_sha,
                "inferred_filename": inferred_filename,
            }),
        );
        if let Some(filename) = inferred_filename.as_deref() {
            if let Some(model) = local_models.iter().find(|model| {
                Path::new(&model.relative_path)
                    .file_name()
                    .map(|n| n.to_string_lossy() == filename)
                    .unwrap_or(false)
            }) {
                emit_story_model_preflight_log(
                    app,
                    story_id,
                    started_at,
                    "sha",
                    "Checking cached SHA for filename-matched local model",
                    json!({
                        "candidate": model.relative_path,
                        "candidate_size_bytes": model.size_bytes,
                    }),
                );
                let actual_sha = cached_sha256_for_file(
                    &model.relative_path,
                    Path::new(&model.path),
                    app,
                    story_id,
                    started_at,
                )
                .ok()
                .flatten();
                emit_story_model_preflight_log(
                    app,
                    story_id,
                    started_at,
                    "sha",
                    "Finished cached SHA check for filename-matched local model",
                    json!({
                        "candidate": model.relative_path,
                        "expected_sha256": expected_sha,
                        "actual_sha256": actual_sha,
                    }),
                );
                let mut candidate = model.clone();
                candidate.sha256 = actual_sha.clone();
                let status = match actual_sha.as_deref() {
                    Some(actual) if actual == expected_sha => StoryModelPreflightStatus::Ready,
                    Some(_) => StoryModelPreflightStatus::ShaMismatch,
                    None => StoryModelPreflightStatus::Ready,
                };
                let message = match actual_sha.as_deref() {
                    Some(actual) if actual != expected_sha => Some("We found the model, but this is not the file the author used to do this story. Continue anyway?".to_string()),
                    None => Some("Found the requested model by filename. SHA-256 is not cached yet, so launch is continuing without blocking to hash the full GGUF.".to_string()),
                    _ => None,
                };

                return story_model_preflight_response(
                    status,
                    story_id.to_string(),
                    requested_url,
                    requested_sha256,
                    inferred_filename,
                    Some(model.relative_path.clone()),
                    Some(candidate),
                    local_models,
                    None,
                    message,
                );
            }
        }

        // The author's exact pinned file is absent — but a proven quant of the
        // same lineage still beats a download prompt. Same substitution rule
        // as the no-SHA branch; the pin only ever verified the file it named.
        if let Some(model) = proven_same_family_match(
            requested_url.as_deref(),
            inferred_filename.as_deref(),
            &local_models,
            settings.llm.model_path.as_deref(),
        ) {
            emit_story_model_preflight_log(
                app,
                story_id,
                started_at,
                "known_good",
                "Using a proven local model of the story's own lineage",
                json!({
                    "model_path": model.relative_path,
                    "requested_url": requested_url,
                }),
            );
            let message = Some(format!(
                "The story's exact file is not downloaded; using {} — the same model lineage, already proven on this machine.",
                model.relative_path
            ));
            return story_model_preflight_response(
                StoryModelPreflightStatus::Ready,
                story_id.to_string(),
                requested_url,
                requested_sha256,
                inferred_filename,
                Some(model.relative_path.clone()),
                Some(model),
                local_models,
                None,
                message,
            );
        }

        let unsafe_reason = requested_url.as_deref().and_then(unsafe_download_reason);
        emit_story_model_preflight_log(
            app,
            story_id,
            started_at,
            "missing",
            "No local filename match for SHA-protected story model",
            json!({
                "requested_url": requested_url,
                "unsafe_reason": unsafe_reason,
            }),
        );
        return story_model_preflight_response(
            if unsafe_reason.is_some() {
                StoryModelPreflightStatus::Unsafe
            } else {
                StoryModelPreflightStatus::MissingSafe
            },
            story_id.to_string(),
            requested_url,
            requested_sha256,
            inferred_filename,
            None,
            None,
            local_models,
            unsafe_reason,
            None,
        );
    }

    if let Some(filename) = inferred_filename.as_deref() {
        emit_story_model_preflight_log(
            app,
            story_id,
            started_at,
            "filename_match",
            "Story has no SHA; checking local models by inferred filename",
            json!({
                "inferred_filename": filename,
            }),
        );
        if let Some(model) = local_models.iter().find(|model| {
            Path::new(&model.relative_path)
                .file_name()
                .map(|n| n.to_string_lossy() == filename)
                .unwrap_or(false)
        }) {
            emit_story_model_preflight_log(
                app,
                story_id,
                started_at,
                "ready",
                "Found local model by filename",
                json!({
                    "model_path": model.relative_path,
                }),
            );
            return story_model_preflight_response(
                StoryModelPreflightStatus::Ready,
                story_id.to_string(),
                requested_url,
                requested_sha256,
                inferred_filename,
                Some(model.relative_path.clone()),
                Some(model.clone()),
                local_models,
                None,
                None,
            );
        }
    }

    // The requested file (or the quant chosen from the requested repo) is not
    // local — but a proven model of the same lineage is just as good, and the
    // player has already shown it runs. This is the branch that makes a
    // machine with `UD-Q6_K` downloaded stop being asked to fetch `UD-Q5_K_S`
    // of the very same repo — and it needs no network, so a repo-form story
    // still launches offline against a proven local quant.
    if let Some(model) = proven_same_family_match(
        requested_url.as_deref(),
        inferred_filename.as_deref(),
        &local_models,
        settings.llm.model_path.as_deref(),
    ) {
        emit_story_model_preflight_log(
            app,
            story_id,
            started_at,
            "known_good",
            "Using a proven local model of the story's own lineage",
            json!({
                "model_path": model.relative_path,
                "requested_url": requested_url,
            }),
        );
        let message = Some(format!(
            "The story's exact file is not downloaded; using {} — the same model lineage, already proven on this machine.",
            model.relative_path
        ));
        return story_model_preflight_response(
            StoryModelPreflightStatus::Ready,
            story_id.to_string(),
            requested_url,
            requested_sha256,
            inferred_filename,
            Some(model.relative_path.clone()),
            Some(model),
            local_models,
            None,
            message,
        );
    }

    let unsafe_reason = requested_url.as_deref().and_then(unsafe_download_reason);
    emit_story_model_preflight_log(
        app,
        story_id,
        started_at,
        "missing",
        "Story requested model is not local",
        json!({
            "requested_url": requested_url,
            "unsafe_reason": unsafe_reason,
        }),
    );
    story_model_preflight_response(
        if unsafe_reason.is_some() {
            StoryModelPreflightStatus::Unsafe
        } else {
            StoryModelPreflightStatus::MissingSafe
        },
        story_id.to_string(),
        requested_url,
        requested_sha256,
        inferred_filename,
        None,
        None,
        local_models,
        unsafe_reason,
        None,
    )
}

// ─── Download Engine ───────────────────────────────────────────────────

/// "VLM (gemma-4-E4B-it-Q5_K_M)" — named after the configured file, since the
/// player can pick any vision model.
fn vlm_display_name(model_path: &str) -> String {
    let stem = Path::new(model_path)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| model_path.to_string());
    format!("VLM ({stem})")
}

/// Source attribution for installed files, including stamps from older builds.
/// Integrity/skip checks use download_storage's verified stamp and fingerprint.
pub(crate) fn download_stamp_url(dest: &Path) -> Option<String> {
    #[derive(Deserialize)]
    struct Origin {
        url: String,
    }
    let bytes = std::fs::read(super::download_storage::stamp_path(dest)).ok()?;
    serde_json::from_slice::<Origin>(&bytes)
        .ok()
        .map(|stamp| stamp.url)
}

pub(crate) const DOWNLOAD_PROGRESS_INTERVAL: std::time::Duration =
    std::time::Duration::from_millis(250);

pub(crate) fn file_progress_percent(completed: u64, size: u64) -> f64 {
    if size == 0 {
        0.0
    } else {
        (completed.min(size) as f64 / size as f64) * 100.0
    }
}

/// Plain-HTTP throughput, smoothed by elapsed time rather than poll count.
/// Xet meters its network callbacks separately. Resume bytes are only a baseline.
pub(crate) struct SpeedGauge {
    last_at: Instant,
    last_bytes: u64,
    ema: Option<f64>,
}

const SPEED_HALF_LIFE_SECS: f64 = 3.0;

impl SpeedGauge {
    pub(crate) fn new(start_bytes: u64) -> Self {
        Self {
            last_at: Instant::now(),
            last_bytes: start_bytes,
            ema: None,
        }
    }

    pub(crate) fn sample(&mut self, bytes_now: u64) -> f64 {
        self.sample_at(bytes_now, Instant::now())
    }

    fn sample_at(&mut self, bytes_now: u64, now: Instant) -> f64 {
        let dt = now.duration_since(self.last_at).as_secs_f64();
        if dt <= 0.0 {
            return self.ema.unwrap_or(0.0);
        }
        let instantaneous = bytes_now.saturating_sub(self.last_bytes) as f64 / dt;
        let alpha = 1.0 - 2.0_f64.powf(-dt / SPEED_HALF_LIFE_SECS);
        let ema = match self.ema {
            Some(prev) => prev + alpha * (instantaneous - prev),
            None => instantaneous,
        };
        self.ema = Some(ema);
        self.last_at = now;
        self.last_bytes = bytes_now;
        ema
    }
}

/// Download and verify one file using the shared durable partial lifecycle.
pub async fn download_file(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    expected_sha: Option<&str>,
    cancel: &AtomicBool,
    app: Option<&AppHandle>,
    mut on_progress: impl FnMut(u64, u64, f64, f64, DownloadState),
) -> Result<(), String> {
    use super::download_transfer as transfer;
    let models = &get_paths().models;
    transfer::prepare_attempt(models, dest, url).map_err(|e| e.to_string())?;
    let prepared = transfer::with_phase(
        transfer::prepare(client, url, dest, expected_sha, cancel, app),
        cancel,
        || on_progress(0, 0, 0.0, 0.0, DownloadState::Queued),
    )
    .await
    .map_err(|e| e.to_string())?;
    transfer::preflight(std::slice::from_ref(&prepared), models).map_err(|e| e.to_string())?;
    transfer::run(client, prepared, models, cancel, app, |p| {
        on_progress(p.bytes, p.total, p.speed, p.percent, p.state)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Offline HTTP transport fixture entrypoint; production always prepares the
/// whole selected plan before requesting file bodies.
#[cfg(test)]
async fn download_file_plain(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(u64, u64, f64, f64),
) -> Result<(), String> {
    use super::{download_storage as storage, download_transfer as transfer};
    let source = storage::saved_source(dest, url, None)
        .map_err(|e| e.to_string())?
        .unwrap_or_else(|| storage::Source::new(url));
    let mut partial = storage::PartialFile::open(dest, source, None, false, cancel)
        .await
        .map_err(|e| e.to_string())?;
    if let Err(e) = transfer::http_into(client, &mut partial, cancel, |p| {
        on_progress(p.bytes, p.total, p.speed, p.percent)
    })
    .await
    {
        return Err(partial.interrupted(e).await.to_string());
    }
    partial
        .verify_and_promote(cancel, |_, _| {})
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Files to download for a given model role.
struct ModelDownloadPlan {
    role: ModelRole,
    display_name: String,
    files: Vec<(String, PathBuf)>, // (url, destination)
}

/// Build the download plan for a model role from the resolved model registry
/// (code defaults <- `models.yml`), never from settings.json.
fn plan_for_role(role: &ModelRole) -> Result<ModelDownloadPlan, String> {
    let reg = resolve_models();
    let models_dir = &get_paths().models;

    match role {
        ModelRole::TextEmbedding => {
            let cfg = &reg.text_embedding;
            Ok(ModelDownloadPlan {
                role: ModelRole::TextEmbedding,
                display_name: "Text Embedding (BGE-small)".to_string(),
                files: vec![
                    (
                        cfg.model_url.clone(),
                        resolve_model_path(&cfg.model_path, models_dir),
                    ),
                    (
                        cfg.tokenizer_url.clone(),
                        resolve_model_path(&cfg.tokenizer_path, models_dir),
                    ),
                ],
            })
        }
        ModelRole::Vlm => {
            let cfg = &reg.vlm;
            Ok(ModelDownloadPlan {
                role: ModelRole::Vlm,
                display_name: vlm_display_name(&cfg.model_path),
                files: vec![
                    (
                        cfg.model_url.clone(),
                        resolve_model_path(&cfg.model_path, models_dir),
                    ),
                    (
                        cfg.mmproj_url.clone(),
                        resolve_model_path(&cfg.mmproj_path, models_dir),
                    ),
                ],
            })
        }
        ModelRole::Clip => {
            let cfg = &reg.clip;
            let clip_dir = resolve_model_path(&cfg.path, models_dir);
            Ok(ModelDownloadPlan {
                role: ModelRole::Clip,
                display_name: "CLIP (SigLIP2)".to_string(),
                files: vec![
                    (cfg.visual_url.clone(), clip_dir.join("visual.onnx")),
                    (cfg.textual_url.clone(), clip_dir.join("textual.onnx")),
                    (cfg.tokenizer_url.clone(), clip_dir.join("tokenizer.json")),
                ],
            })
        }
        ModelRole::ChatLlm => {
            let cfg = &reg.chat_llm;
            match (&cfg.default_url, &cfg.default_path) {
                (Some(url), Some(path)) => {
                    let dest = resolve_model_path(path, models_dir);
                    Ok(ModelDownloadPlan {
                        role: ModelRole::ChatLlm,
                        display_name: "Chat LLM".to_string(),
                        files: vec![(url.clone(), dest)],
                    })
                }
                _ => Err("Chat LLM has no configured download URL and path".to_string()),
            }
        }
    }
}

/// Resolve a model path (relative to models_dir, or absolute) — the shared
/// rule in `fs/stored_path.rs`.
fn resolve_model_path(path: &str, models_dir: &Path) -> PathBuf {
    crate::fs::stored_path::resolve(path, models_dir)
}

/// Download all files for a single model role.
pub async fn download_model_files(
    app: &AppHandle,
    role: &ModelRole,
    cancel: &AtomicBool,
) -> Result<(), String> {
    execute_download_plan(app, plan_for_role(role)?, cancel).await
}

/// Download a chat model chosen in the model browser, plus whichever extras
/// were ticked.
///
/// Everything arrives as one plan so the progress dialog counts "file 2 of 3"
/// across the whole selection rather than restarting per companion, and a
/// cancel stops the lot.
pub async fn download_chat_selection(
    app: &AppHandle,
    files: Vec<(String, PathBuf)>,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let files = expand_selected_shards(files)?;
    if files.is_empty() {
        return Err("Nothing selected to download".to_string());
    }
    for (url, _) in &files {
        if let Some(reason) = unsafe_download_reason(url) {
            return Err(format!("Refusing to download from {url}: {reason}"));
        }
    }
    execute_download_plan(
        app,
        ModelDownloadPlan {
            role: ModelRole::ChatLlm,
            display_name: "Chat model".to_string(),
            files,
        },
        cancel,
    )
    .await
}

/// The browser selects a model by its first shard. Expand that into the
/// actual on-disk file set before sizing, pinning, or transferring anything.
fn expand_selected_shards(files: Vec<(String, PathBuf)>) -> Result<Vec<(String, PathBuf)>, String> {
    let mut result = Vec::new();
    let mut destinations = BTreeMap::<PathBuf, String>::new();
    for (url, dest) in files {
        let mut parsed = url::Url::parse(&url).map_err(|e| e.to_string())?;
        let mut expanded = Vec::new();
        if let Some((_, index)) = super::repo::parse_shard(parsed.path()) {
            let (head, total_text) = parsed
                .path()
                .trim_end_matches(".gguf")
                .rsplit_once("-of-")
                .unwrap();
            let total: u32 = total_text.parse().map_err(|_| "Invalid shard count")?;
            if index == 0 || total == 0 || total > 1024 || index > total {
                return Err("Invalid model shard count".into());
            }
            let (prefix, index_text) = head.rsplit_once('-').unwrap();
            let prefix = prefix.to_string();
            let total_text = total_text.to_string();
            let width = index_text.len();
            let name = dest
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or("Invalid model destination")?;
            let (dest_head, dest_total) = name
                .trim_end_matches(".gguf")
                .rsplit_once("-of-")
                .ok_or("Sharded model destination must retain its shard suffix")?;
            let (dest_prefix, dest_index) = dest_head
                .rsplit_once('-')
                .ok_or("Invalid shard destination")?;
            if dest_total != total_text || dest_index.parse::<u32>().ok() != Some(index) {
                return Err("Model shard destination does not match its source".into());
            }
            for part in 1..=total {
                parsed.set_path(&format!("{prefix}-{part:0width$}-of-{total_text}.gguf"));
                expanded.push((
                    parsed.to_string(),
                    dest.with_file_name(format!(
                        "{dest_prefix}-{part:0width$}-of-{total_text}.gguf"
                    )),
                ));
            }
        } else {
            expanded.push((url, dest));
        }
        for (url, dest) in expanded {
            if let Some(previous) = destinations.get(&dest) {
                if previous != &url {
                    return Err(format!(
                        "Two downloads target the same file: {}",
                        dest.display()
                    ));
                }
            } else {
                destinations.insert(dest.clone(), url.clone());
                result.push((url, dest));
            }
        }
    }
    Ok(result)
}

async fn execute_download_plan(
    app: &AppHandle,
    plan: ModelDownloadPlan,
    cancel: &AtomicBool,
) -> Result<(), String> {
    use super::{download_storage as storage, download_transfer as transfer};
    let file_count = plan.files.len() as u32;
    let client = reqwest::Client::builder()
        .user_agent("AgenticStory/0.1")
        .connect_timeout(std::time::Duration::from_secs(20))
        .read_timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;
    let models = &get_paths().models;
    let emit = |i: usize, dest: &Path, p: transfer::Progress, error: Option<String>| {
        let _ = app.emit(
            "model_download_progress",
            &DownloadProgress {
                model_id: format!("{:?}", plan.role),
                model_name: plan.display_name.clone(),
                filename: dest
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                file_index: i as u32 + 1,
                file_count,
                percent: p.percent,
                bytes_downloaded: p.bytes,
                bytes_total: p.total,
                speed: p.speed,
                state: p.state,
                error,
            },
        );
    };
    let mut active_index = 0;
    let result = async {
        if let Some((url, dest)) = plan
            .files
            .iter()
            .find(|(url, dest)| !storage::installed_matches(dest, url))
        {
            transfer::prepare_attempt(models, dest, url)?;
        }
        let mut prepared = Vec::new();
        let mut revisions = BTreeMap::<String, String>::new();
        // Obtain sizes/hashes for every shard and companion before any body.
        for (i, (url, dest)) in plan.files.iter().enumerate() {
            active_index = i;
            let key = transfer::revision_key(url);
            let revision = key
                .as_ref()
                .and_then(|key| revisions.get(key))
                .map(String::as_str);
            let file = transfer::with_phase(
                transfer::prepare_at_revision(
                    &client,
                    url,
                    dest,
                    None,
                    revision,
                    cancel,
                    Some(app),
                ),
                cancel,
                || {
                    emit(
                        i,
                        dest,
                        transfer::Progress::phase(DownloadState::Queued, 0, 0),
                        None,
                    )
                },
            )
            .await?;
            if let Some((key, commit)) = key.zip(transfer::pinned_commit(&file.source)) {
                revisions.insert(key, commit);
            }
            storage::record_source(dest, &file.source)?;
            prepared.push(file);
        }
        transfer::preflight(&prepared, models)?;
        for (i, file) in prepared.into_iter().enumerate() {
            active_index = i;
            storage::cancelled(cancel)?;
            let dest = file.dest.clone();
            let total = file.source.size.unwrap_or(0);
            transfer::run(&client, file, models, cancel, Some(app), |p| {
                emit(i, &dest, p, None)
            })
            .await?;
            emit(
                i,
                &dest,
                transfer::Progress {
                    bytes: total,
                    total,
                    speed: 0.0,
                    percent: 100.0,
                    state: DownloadState::Complete,
                },
                None,
            );
        }
        Ok::<_, storage::DownloadError>(())
    }
    .await;
    if let Err(e) = &result {
        let _ = app.emit_transparency_log(TransparencyLogEntry::new(
            if e.kind == storage::ErrorKind::Storage {
                Category::DiskWrite
            } else {
                Category::System
            },
            Severity::Warning,
            "model_download",
            e.to_string(),
        ));
        if let Some((_, dest)) = plan.files.get(active_index) {
            emit(
                active_index,
                dest,
                transfer::Progress::phase(
                    if e.kind == storage::ErrorKind::Cancelled {
                        DownloadState::Cancelled
                    } else {
                        DownloadState::Failed
                    },
                    0,
                    0,
                ),
                Some(e.to_string()),
            );
        }
    }
    result.map_err(|e| e.to_string())
}

fn story_download_destination(url: &str, sha256: Option<&str>) -> Result<PathBuf, String> {
    let filename = infer_filename_from_url(url)
        .ok_or_else(|| "Story model URL must end with a .gguf filename".to_string())?;
    if filename.to_ascii_lowercase().starts_with("mmproj-") {
        return Err(
            "Story model URL points at a vision projector (mmproj), not a chat model".to_string(),
        );
    }
    let models_dir = get_paths().models.clone();
    let mut dest = models_dir.join(&filename);

    if dest.exists() {
        if let Some(expected) = sha256.and_then(normalize_sha256) {
            let actual =
                cached_sha256_for_file(&filename, &dest, None, "story_download", Instant::now())?;
            if actual.as_deref().is_some_and(|actual| actual != expected) {
                let hash_prefix = &expected[..8];
                let stem = Path::new(&filename)
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "model".to_string());
                dest = models_dir.join(format!("{}-author-{}.gguf", stem, hash_prefix));
            }
        }
    }

    let canonical_parent = dest
        .parent()
        .unwrap_or(&models_dir)
        .canonicalize()
        .unwrap_or_else(|_| models_dir.clone());
    let canonical_models = models_dir
        .canonicalize()
        .unwrap_or_else(|_| models_dir.clone());
    if !canonical_parent.starts_with(&canonical_models) {
        return Err("Refusing to write outside the models directory".to_string());
    }

    Ok(dest)
}

/// Download a story-requested chat/game LLM and return the relative model path.
pub async fn download_story_llm_model(
    app: &AppHandle,
    url: &str,
    sha256: Option<&str>,
    force_unsafe: bool,
    cancel: &AtomicBool,
) -> Result<String, String> {
    if let Some(reason) = unsafe_download_reason(url) {
        if !force_unsafe {
            return Err(format!("Unsafe model download blocked: {}", reason));
        }
    }

    let expected_sha = sha256.and_then(normalize_sha256);
    let dest = story_download_destination(url, expected_sha.as_deref())?;
    let models_dir = get_paths().models.clone();
    let relative_path = relative_model_path(&dest, &models_dir)
        .ok_or_else(|| "Downloaded model path is outside the models directory".to_string())?;

    if dest.exists() {
        if let Some(expected) = expected_sha.as_deref() {
            let actual = cached_sha256_for_file(
                &relative_path,
                &dest,
                Some(app),
                "story_download",
                Instant::now(),
            )?;
            if actual.as_deref() == Some(expected) || actual.is_none() {
                return Ok(relative_path);
            }
        } else {
            return Ok(relative_path);
        }
    }

    let client = reqwest::Client::builder()
        .user_agent("AgenticStory/0.1")
        .connect_timeout(std::time::Duration::from_secs(20))
        .read_timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let filename = dest
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "model.gguf".to_string());
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "story_model_download",
            format!("Preparing story model download: {}", filename),
        )
        .with_details(json!({ "url": url })),
    );

    let _ = app.emit(
        "model_download_progress",
        &DownloadProgress {
            model_id: "StoryLlm".to_string(),
            model_name: "Story LLM".to_string(),
            filename: filename.clone(),
            file_index: 1,
            file_count: 1,
            percent: 0.0,
            bytes_downloaded: 0,
            bytes_total: 0,
            speed: 0.0,
            state: DownloadState::Downloading,
            error: None,
        },
    );

    let app_clone = app.clone();
    let filename_for_progress = filename.clone();
    download_file(
        &client,
        url,
        &dest,
        expected_sha.as_deref(),
        cancel,
        Some(app),
        move |downloaded, total, speed, percent, state| {
            let _ = app_clone.emit(
                "model_download_progress",
                &DownloadProgress {
                    model_id: "StoryLlm".to_string(),
                    model_name: "Story LLM".to_string(),
                    filename: filename_for_progress.clone(),
                    file_index: 1,
                    file_count: 1,
                    percent,
                    bytes_downloaded: downloaded,
                    bytes_total: total,
                    speed,
                    state,
                    error: None,
                },
            );
        },
    )
    .await?;

    if let Some(expected) = expected_sha.as_deref() {
        let _ = remember_sha256_for_file(&relative_path, &dest, expected);
    }

    let _ = app.emit(
        "model_download_progress",
        &DownloadProgress {
            model_id: "StoryLlm".to_string(),
            model_name: "Story LLM".to_string(),
            filename,
            file_index: 1,
            file_count: 1,
            percent: 100.0,
            bytes_downloaded: 0,
            bytes_total: 0,
            speed: 0.0,
            state: DownloadState::Complete,
            error: None,
        },
    );

    Ok(relative_path)
}

/// Download all missing required models (embedding, clip, vlm) sequentially.
///
/// `vlm_files` replaces the registry's VLM plan when the caller already chose
/// an image-analysis pair for this machine, see
/// `analysis_commands::plan_vlm_for_download_all` (empty: one is ready, so
/// there is nothing to fetch). `None` keeps the code
/// default (a pair the player pinned in models.yml is already the resolved
/// registry, so it is honored either way).
pub async fn download_all_required(
    app: &AppHandle,
    cancel: &AtomicBool,
    vlm_files: Option<Vec<(String, PathBuf)>>,
) -> Result<(), String> {
    let required_roles = [ModelRole::TextEmbedding, ModelRole::Clip, ModelRole::Vlm];
    let mut files = Vec::new();
    for role in &required_roles {
        if cancel.load(Ordering::Relaxed) {
            return Err("Download cancelled".to_string());
        }

        if let (ModelRole::Vlm, Some(chosen)) = (role, &vlm_files) {
            // The browser names a model by its first shard; mirror
            // `download_chat_selection` so a sharded quant arrives whole.
            let chosen = expand_selected_shards(chosen.clone())?;
            for (url, _) in &chosen {
                if let Some(reason) = unsafe_download_reason(url) {
                    return Err(format!("Refusing to download from {url}: {reason}"));
                }
            }
            files.extend(chosen.into_iter().filter(|(_, dest)| !dest.exists()));
            continue;
        }

        let plan = plan_for_role(role)?;
        let all_exist = plan.files.iter().all(|(_, dest)| dest.exists());
        if all_exist {
            continue;
        }

        files.extend(plan.files);
    }

    if files.is_empty() {
        return Ok(());
    }
    execute_download_plan(
        app,
        ModelDownloadPlan {
            role: ModelRole::TextEmbedding,
            display_name: "Required models".into(),
            files,
        },
        cancel,
    )
    .await
}

/// Get the install status for all model roles, from the resolved registry.
pub fn list_model_status() -> Vec<ModelRoleStatus> {
    let reg = resolve_models();
    let models_dir = &get_paths().models;

    let mut statuses = Vec::new();

    // Text Embedding
    {
        let cfg = &reg.text_embedding;
        let model_path = resolve_model_path(&cfg.model_path, models_dir);
        let tok_path = resolve_model_path(&cfg.tokenizer_path, models_dir);
        let model_exists = model_path.exists();
        let tok_exists = tok_path.exists();
        statuses.push(ModelRoleStatus {
            role: ModelRole::TextEmbedding,
            display_name: "Text Embedding (BGE-small)".to_string(),
            installed: model_exists && tok_exists,
            files: vec![
                ModelFileStatus {
                    filename: model_path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_default(),
                    path: model_path.display().to_string(),
                    exists: model_exists,
                    size_bytes: model_path.metadata().map(|m| m.len()).unwrap_or(0),
                    url: cfg.model_url.clone(),
                    expected_bytes: None,
                },
                ModelFileStatus {
                    filename: tok_path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_default(),
                    path: tok_path.display().to_string(),
                    exists: tok_exists,
                    size_bytes: tok_path.metadata().map(|m| m.len()).unwrap_or(0),
                    url: cfg.tokenizer_url.clone(),
                    expected_bytes: None,
                },
            ],
        });
    }

    // CLIP
    {
        let cfg = &reg.clip;
        let clip_dir = resolve_model_path(&cfg.path, models_dir);
        let visual_path = clip_dir.join("visual.onnx");
        let textual_path = clip_dir.join("textual.onnx");
        let tokenizer_path = clip_dir.join("tokenizer.json");
        let vis_exists = visual_path.exists();
        let tex_exists = textual_path.exists();
        let tok_exists = tokenizer_path.exists();
        statuses.push(ModelRoleStatus {
            role: ModelRole::Clip,
            display_name: "CLIP (SigLIP2 So400m)".to_string(),
            installed: vis_exists && tex_exists && tok_exists,
            files: vec![
                ModelFileStatus {
                    filename: "visual.onnx".to_string(),
                    path: visual_path.display().to_string(),
                    exists: vis_exists,
                    size_bytes: visual_path.metadata().map(|m| m.len()).unwrap_or(0),
                    url: cfg.visual_url.clone(),
                    expected_bytes: None,
                },
                ModelFileStatus {
                    filename: "textual.onnx".to_string(),
                    path: textual_path.display().to_string(),
                    exists: tex_exists,
                    size_bytes: textual_path.metadata().map(|m| m.len()).unwrap_or(0),
                    url: cfg.textual_url.clone(),
                    expected_bytes: None,
                },
                ModelFileStatus {
                    filename: "tokenizer.json".to_string(),
                    path: tokenizer_path.display().to_string(),
                    exists: tok_exists,
                    size_bytes: tokenizer_path.metadata().map(|m| m.len()).unwrap_or(0),
                    url: cfg.tokenizer_url.clone(),
                    expected_bytes: None,
                },
            ],
        });
    }

    // VLM
    {
        // The pair analysis will really use (often the player's chat model);
        // the registry's own only while none is installed.
        let cfg = &reg.vlm;
        let (model_path, mmproj_path) = match super::vlm_select::effective_vlm_pair() {
            Some(pair) => (pair.model_path, pair.mmproj_path),
            None => (
                resolve_model_path(&cfg.model_path, models_dir),
                resolve_model_path(&cfg.mmproj_path, models_dir),
            ),
        };
        let model_exists = model_path.exists();
        let mm_exists = mmproj_path.exists();
        statuses.push(ModelRoleStatus {
            role: ModelRole::Vlm,
            display_name: vlm_display_name(&model_path.to_string_lossy()),
            installed: model_exists && mm_exists,
            files: vec![
                ModelFileStatus {
                    filename: model_path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_default(),
                    path: model_path.display().to_string(),
                    exists: model_exists,
                    size_bytes: model_path.metadata().map(|m| m.len()).unwrap_or(0),
                    url: cfg.model_url.clone(),
                    expected_bytes: None,
                },
                ModelFileStatus {
                    filename: mmproj_path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_default(),
                    path: mmproj_path.display().to_string(),
                    exists: mm_exists,
                    size_bytes: mmproj_path.metadata().map(|m| m.len()).unwrap_or(0),
                    url: cfg.mmproj_url.clone(),
                    expected_bytes: None,
                },
            ],
        });
    }

    // Chat LLM
    {
        let cfg = &reg.chat_llm;
        let local_models = list_local_chat_models(false).unwrap_or_default();
        let files = local_models
            .iter()
            .map(|model| ModelFileStatus {
                filename: model.relative_path.clone(),
                path: model.path.clone(),
                exists: true,
                size_bytes: model.size_bytes,
                url: cfg.default_url.clone().unwrap_or_default(),
                expected_bytes: None,
            })
            .collect::<Vec<_>>();
        statuses.push(ModelRoleStatus {
            role: ModelRole::ChatLlm,
            display_name: "Chat LLM".to_string(),
            installed: !files.is_empty(),
            files,
        });
    }

    for file in statuses.iter_mut().flat_map(|status| status.files.iter_mut()) {
        file.expected_bytes = crate::fs::model_registry::known_download_bytes(&file.url);
    }

    statuses
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── A repo request resolved for this machine ───────────────────────

    const BIG: &str = "unsloth/gemma-4-26B-A4B-it-GGUF";
    const SMALL: &str = "unsloth/gemma-4-E4B-it-GGUF";

    fn staged(
        repo: &str,
        rows: &[(&str, crate::llm::fit::FitVerdict, bool)],
    ) -> crate::analysis::repo::ChatModelBrowse {
        use crate::analysis::repo::test_support::{browse, option};
        let options = rows
            .iter()
            .enumerate()
            .map(|(i, (label, verdict, recommended))| {
                let mut option = option(repo, label, *verdict, 10_000_000_000 + i as u64 * 3_000_000_000);
                option.recommended = *recommended;
                option
            })
            .collect();
        browse(repo, options)
    }

    #[test]
    fn resolution_prefers_the_requested_repos_recommendation() {
        use crate::llm::fit::FitVerdict::*;
        let browse = staged(BIG, &[("UD-Q3_K_XL", FitsSpill, true), ("UD-Q4_K_S", TightSpill, false)]);
        let resolution = resolution_from(&browse).unwrap();
        assert!(resolution.url.ends_with("model-UD-Q3_K_XL.gguf"));
        assert_eq!(resolution.requested_repo, BIG);
        assert_eq!(resolution.resolved_repo, BIG);
    }

    #[test]
    fn a_sibling_fallback_resolves_to_the_siblings_recommendation_and_names_both_repos() {
        use crate::llm::fit::FitVerdict::*;
        let mut browse = staged(BIG, &[("UD-Q3_K_XL", TightSpill, false), ("UD-Q4_K_S", WontFit, false)]);
        browse.fallback = Some(Box::new(staged(SMALL, &[("UD-Q5_K_XL", Fits, true)])));
        let resolution = resolution_from(&browse).unwrap();
        assert!(resolution.url.ends_with("model-UD-Q5_K_XL.gguf"));
        assert!(resolution.url.contains(SMALL));
        assert_eq!(resolution.requested_repo, BIG);
        assert_eq!(resolution.resolved_repo, SMALL);
    }

    /// A repo outside the sibling table with no pick still resolves: the
    /// first row that runs here at all, else the smallest — the missing-model
    /// path then explains it, as before.
    #[test]
    fn without_recommendation_or_sibling_the_first_fitting_row_wins_then_the_first() {
        use crate::llm::fit::FitVerdict::*;
        let qwen = "unsloth/Qwen3.8-27B-GGUF";
        let browse = staged(qwen, &[("UD-Q2_K_XL", WontFit, false), ("Q8_0", Fits, false)]);
        let resolution = resolution_from(&browse).unwrap();
        assert!(resolution.url.ends_with("model-Q8_0.gguf"));
        assert_eq!(resolution.resolved_repo, qwen);

        let nothing = staged(qwen, &[("UD-Q2_K_XL", WontFit, false), ("Q8_0", WontFit, false)]);
        assert!(resolution_from(&nothing).unwrap().url.ends_with("model-UD-Q2_K_XL.gguf"));
        assert!(resolution_from(&staged(qwen, &[])).is_none());
    }

    /// E4B standing in for the 26B is the same family, so the family-mismatch
    /// warning (meant for "the story wanted Gemma, you loaded Qwen") stays
    /// quiet — and the pref key the story files under does not move.
    #[test]
    fn a_sibling_fallback_is_not_a_family_mismatch() {
        let requested = model_family(&format!("https://huggingface.co/{BIG}/resolve/main/gemma-4-26B-A4B-it-UD-Q4_K_S.gguf"));
        let resolved = model_family(&format!("https://huggingface.co/{SMALL}/resolve/main/gemma-4-E4B-it-UD-Q5_K_XL.gguf"));
        assert_eq!(requested.as_ref().map(|f| f.key.as_str()), Some("gemma-4"));
        assert_eq!(resolved.as_ref().map(|f| f.key.as_str()), Some("gemma-4"));
        assert!(!families_conflict(requested.as_ref(), resolved.as_ref()));
    }

    // ── URL Classification ─────────────────────────────────────────────

    #[test]
    fn classify_huggingface_main() {
        assert_eq!(
            classify_download_url(
                "https://huggingface.co/BAAI/bge-small-en-v1.5/resolve/main/onnx/model.onnx"
            ),
            Severity::Info,
        );
    }

    #[test]
    fn classify_huggingface_cdn() {
        assert_eq!(
            classify_download_url("https://cdn-lfs.huggingface.co/repos/foo/bar"),
            Severity::Info,
        );
    }

    #[test]
    fn classify_civitai() {
        assert_eq!(
            classify_download_url("https://civitai.com/api/download/models/12345"),
            Severity::Info,
        );
    }

    #[test]
    fn classify_xet_cdn_hosts() {
        assert_eq!(
            classify_download_url("https://cas-server.xethub.hf.co/v1/reconstructions/abc"),
            Severity::Info,
        );
        assert_eq!(
            classify_download_url("https://transfer.xethub.hf.co/xorbs/default/abc"),
            Severity::Info,
        );
        assert_eq!(
            classify_download_url("https://cas-bridge.xethub.hf.co/xet-bridge-us/abc"),
            Severity::Info,
        );
    }

    #[test]
    fn classify_http_known_host_is_warning() {
        assert_eq!(
            classify_download_url("http://huggingface.co/BAAI/model.gguf"),
            Severity::Warning,
        );
    }

    #[test]
    fn classify_unknown_host_is_warning() {
        assert_eq!(
            classify_download_url("https://sketchy-site.ru/model.gguf"),
            Severity::Warning,
        );
    }

    #[test]
    fn classify_garbage_url_is_warning() {
        assert_eq!(classify_download_url("not-a-url"), Severity::Warning);
    }

    // ── Domain Extraction ──────────────────────────────────────────────

    #[test]
    fn extract_domain_huggingface() {
        assert_eq!(
            extract_domain("https://huggingface.co/BAAI/model.onnx"),
            "huggingface.co"
        );
    }

    #[test]
    fn extract_domain_garbage() {
        assert_eq!(extract_domain("garbage"), "unknown");
    }

    #[test]
    fn extract_domain_with_port() {
        assert_eq!(
            extract_domain("http://localhost:8080/model.onnx"),
            "localhost"
        );
    }

    #[test]
    fn unsafe_reason_accepts_https_allowlist() {
        assert_eq!(
            unsafe_download_reason("https://huggingface.co/org/model/resolve/main/model.gguf"),
            None,
        );
    }

    #[test]
    fn unsafe_reason_rejects_http() {
        assert_eq!(
            unsafe_download_reason("http://huggingface.co/org/model.gguf"),
            Some("URL does not use HTTPS".to_string()),
        );
    }

    /// These paths do not exist, so classification cannot read their headers
    /// and the filename fallback decides — which is exactly the behaviour
    /// worth pinning here. Metadata-driven classification of real bytes is
    /// covered in `crate::llm::gguf`.
    #[test]
    fn chat_model_filter_excludes_mmproj_and_mtp() {
        assert!(is_chat_selectable_gguf(Path::new(
            "models/analysis/gemma.gguf"
        )));
        assert!(!is_chat_selectable_gguf(Path::new(
            "models/analysis/mmproj-gemma.gguf"
        )));
        // A draft/MTP head is loaded via --spec-draft-model, never as the
        // dialogue model — one showing up in the picker is pure confusion.
        assert!(!is_chat_selectable_gguf(Path::new(
            "models/mtp-gemma-4-12b-it.gguf"
        )));
        assert!(!is_chat_selectable_gguf(Path::new(
            "models/analysis/tokenizer.json"
        )));
    }

    // ── Model family identification ────────────────────────────────────

    fn family_key(name: &str) -> Option<String> {
        model_family(name).map(|f| f.key)
    }

    #[test]
    fn family_ignores_quant_and_size_within_a_lineage() {
        // Different quant, different effective size, same family: no prompt.
        assert_eq!(
            family_key("gemma-4-E4B-it-Q4_K_S.gguf"),
            family_key("gemma-4-26B-A4B-it-UD-Q6_K.gguf")
        );
        assert_eq!(family_key("gemma-4-E4B-it-Q4_K_S.gguf").as_deref(), Some("gemma-4"));
    }

    #[test]
    fn family_separates_different_lineages() {
        assert_ne!(family_key("gemma-4-E4B-it-Q4_K_S.gguf"), family_key("qwen3-8b-q4_k_m.gguf"));
        // Major versions are part of the identity — different chat templates.
        assert_ne!(family_key("gemma-3-12b-it-Q4_K_M.gguf"), family_key("gemma-4-E4B-it-Q4_K_S.gguf"));
        // Mixtral must not be read as Mistral.
        assert_ne!(
            family_key("Mixtral-8x7B-Instruct-v0.1-Q4_K_M.gguf"),
            family_key("Mistral-7B-Instruct-v0.3-Q4_K_M.gguf")
        );
    }

    #[test]
    fn family_survives_vendor_prefixes_and_urls() {
        assert_eq!(
            family_key("Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf"),
            family_key("Llama-3.1-8B-Instruct-Q5_K_M.gguf")
        );
        // A full URL resolves through its last path segment.
        assert_eq!(
            family_key("https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/resolve/main/gemma-4-E4B-it-Q4_K_S.gguf").as_deref(),
            Some("gemma-4")
        );
        // Nested local paths work the same. A glued version (`qwen3`) and a
        // hyphenated one (`qwen-3`) are the same lineage, so both normalize to
        // one key — otherwise repo naming style alone would trigger a prompt.
        assert_eq!(family_key("models/chat/qwen3-8b-q4_k_m.gguf").as_deref(), Some("qwen-3"));
        assert_eq!(
            family_key("qwen3-8b-q4_k_m.gguf"),
            family_key("Qwen-3-8B-Instruct-Q5_K_M.gguf")
        );
        assert_eq!(
            model_family("qwen3-8b-q4_k_m.gguf").map(|f| f.label).as_deref(),
            Some("Qwen 3")
        );
    }

    #[test]
    fn family_falls_back_to_the_leading_name_tokens() {
        // Unknown vendor: keep everything before the parameter count.
        assert_eq!(family_key("brandnew-moe-30b-a3b-q4_k_m.gguf").as_deref(), Some("brandnew-moe"));
    }

    #[test]
    fn conflict_needs_both_families_known() {
        let gemma = model_family("gemma-4-E4B-it-Q4_K_S.gguf");
        let qwen = model_family("qwen3-8b-q4_k_m.gguf");
        assert!(families_conflict(gemma.as_ref(), qwen.as_ref()));
        assert!(!families_conflict(gemma.as_ref(), gemma.as_ref()));
        // Unknown on either side is "cannot compare", never a mismatch — a
        // spurious prompt every launch would train players to click through.
        assert!(!families_conflict(gemma.as_ref(), None));
        assert!(!families_conflict(None, qwen.as_ref()));
        assert!(!families_conflict(None, None));
    }

    // ── Known-good launch match (proven same-lineage substitution) ─────

    fn local(relative: &str, size_bytes: u64) -> LocalLlmModel {
        LocalLlmModel {
            name: relative.to_string(),
            relative_path: relative.to_string(),
            path: format!("/models/{relative}"),
            size_bytes,
            sha256: None,
            source_url: None,
            is_vlm: false,
            verdict: None,
            fit: None,
            family: None,
            completed_story: None,
        }
    }

    fn ok_run(model: &str, size_bytes: u64) -> crate::llm::history::EngineRun {
        crate::llm::history::EngineRun {
            model: model.to_string(),
            file_bytes: size_bytes,
            backend: "apple_unified".into(),
            llama_version: "b1394".into(),
            n_parallel: 7,
            per_slot_ctx: 8192,
            outcome: crate::llm::history::LoadOutcome::Ok,
            measured: None,
            budget_bytes: 51_000_000_000,
            at: 0,
            completed_story: false,
        }
    }

    /// `proven_same_family_match_in` against a fixed machine: seven slots,
    /// 8K context, Metal, build b1394, no stamps unless the test says so.
    fn known_good(
        requested_url: Option<&str>,
        inferred: Option<&str>,
        locals: &[LocalLlmModel],
        default: Option<&str>,
        runs: &[crate::llm::history::EngineRun],
        stamps: &dyn Fn(&Path) -> Option<String>,
    ) -> Option<String> {
        proven_same_family_match_in(
            requested_url,
            inferred,
            locals,
            default,
            runs,
            "apple_unified",
            "b1394",
            7,
            8192,
            stamps,
        )
        .map(|m| m.relative_path)
    }

    const NO_STAMPS: &dyn Fn(&Path) -> Option<String> = &|_| None;
    const REQ_URL: &str =
        "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-Q5_K_S.gguf";
    const REQ_FILE: &str = "gemma-4-26B-A4B-it-UD-Q5_K_S.gguf";

    /// The bug this shipped for: the app recommends `UD-Q5_K_S`, the player
    /// downloaded `UD-Q6_K` of the very same repo, ran it successfully — and
    /// was still asked to download on every Play. Higher quant, same lineage,
    /// proven: auto-play.
    #[test]
    fn a_proven_higher_quant_of_the_requested_lineage_auto_plays() {
        let locals = [local("gemma-4-26B-A4B-it-UD-Q6_K.gguf", 22_903_604_544)];
        let runs = [ok_run("gemma-4-26B-A4B-it-UD-Q6_K.gguf", 22_903_604_544)];
        assert_eq!(
            known_good(Some(REQ_URL), Some(REQ_FILE), &locals, None, &runs, NO_STAMPS),
            Some("gemma-4-26B-A4B-it-UD-Q6_K.gguf".to_string()),
        );
    }

    /// A proven quant BELOW the story's reference is a quality downgrade the
    /// player has not agreed to — it elects instead of auto-playing.
    #[test]
    fn a_proven_smaller_quant_does_not_auto_play() {
        let locals = [local("gemma-4-26B-A4B-it-UD-Q4_K_S.gguf", 15_000_000_000)];
        let runs = [ok_run("gemma-4-26B-A4B-it-UD-Q4_K_S.gguf", 15_000_000_000)];
        assert_eq!(
            known_good(Some(REQ_URL), Some(REQ_FILE), &locals, None, &runs, NO_STAMPS),
            None,
        );
    }

    /// The proven bar (2026-09-08): a same-lineage quant that has
    /// never been loaded here does not auto-play, however well it should fit.
    #[test]
    fn an_unproven_local_does_not_auto_play() {
        let locals = [local("gemma-4-26B-A4B-it-UD-Q6_K.gguf", 22_903_604_544)];
        assert_eq!(
            known_good(Some(REQ_URL), Some(REQ_FILE), &locals, None, &[], NO_STAMPS),
            None,
        );
    }

    #[test]
    fn a_refuted_local_does_not_auto_play() {
        let locals = [local("gemma-4-26B-A4B-it-UD-Q6_K.gguf", 22_903_604_544)];
        let runs = [crate::llm::history::EngineRun {
            outcome: crate::llm::history::LoadOutcome::OutOfMemory,
            ..ok_run("gemma-4-26B-A4B-it-UD-Q6_K.gguf", 22_903_604_544)
        }];
        assert_eq!(
            known_good(Some(REQ_URL), Some(REQ_FILE), &locals, None, &runs, NO_STAMPS),
            None,
        );
    }

    /// Family alone is not lineage: a proven 12B — even at a higher quant —
    /// is a different model than the requested 26B, not a substitute.
    #[test]
    fn a_different_parameter_count_is_not_a_substitute() {
        let locals = [local("gemma-4-12b-it-Q8_0.gguf", 12_669_646_240)];
        let runs = [ok_run("gemma-4-12b-it-Q8_0.gguf", 12_669_646_240)];
        assert_eq!(
            known_good(Some(REQ_URL), Some(REQ_FILE), &locals, None, &runs, NO_STAMPS),
            None,
        );
    }

    #[test]
    fn a_different_family_never_auto_plays() {
        let locals = [local(
            "Mistral-Small-3.2-24B-Instruct-2506-UD-Q5_K_XL.gguf",
            16_788_123_168,
        )];
        let runs = [ok_run(
            "Mistral-Small-3.2-24B-Instruct-2506-UD-Q5_K_XL.gguf",
            16_788_123_168,
        )];
        assert_eq!(
            known_good(Some(REQ_URL), Some(REQ_FILE), &locals, None, &runs, NO_STAMPS),
            None,
        );
    }

    /// A download stamp naming the story's repo settles identity even when
    /// the filename says nothing usable.
    #[test]
    fn a_stamp_on_the_requested_repo_outranks_the_name_heuristic() {
        let locals = [local("my-favorite-model.gguf", 22_000_000_000)];
        let runs = [ok_run("my-favorite-model.gguf", 22_000_000_000)];
        let stamps: &dyn Fn(&Path) -> Option<String> = &|path| {
            (path == Path::new("/models/my-favorite-model.gguf")).then(|| {
                "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-Q6_K.gguf"
                    .to_string()
            })
        };
        assert_eq!(
            known_good(Some(REQ_URL), None, &locals, None, &runs, stamps),
            Some("my-favorite-model.gguf".to_string()),
        );
    }

    /// A story that names only a repo delegates the quant choice — so when
    /// the recommendation is unknowable (offline), any proven quant of that
    /// lineage plays rather than dead-ending on a network dependency.
    #[test]
    fn repo_form_without_a_resolved_quant_waives_the_quant_floor() {
        let locals = [local("gemma-4-26B-A4B-it-UD-Q4_K_S.gguf", 15_000_000_000)];
        let runs = [ok_run("gemma-4-26B-A4B-it-UD-Q4_K_S.gguf", 15_000_000_000)];
        assert_eq!(
            known_good(
                Some("https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF"),
                None,
                &locals,
                None,
                &runs,
                NO_STAMPS,
            ),
            Some("gemma-4-26B-A4B-it-UD-Q4_K_S.gguf".to_string()),
        );
    }

    /// Among several proven matches, the player's default model wins over a
    /// merely larger one — it is the file they chose to make their own.
    #[test]
    fn the_players_default_wins_among_proven_matches() {
        let locals = [
            local("gemma-4-26B-A4B-it-UD-Q6_K.gguf", 22_903_604_544),
            local("gemma-4-26B-A4B-it-UD-Q8_K_XL.gguf", 27_000_000_000),
        ];
        let runs = [
            ok_run("gemma-4-26B-A4B-it-UD-Q6_K.gguf", 22_903_604_544),
            ok_run("gemma-4-26B-A4B-it-UD-Q8_K_XL.gguf", 27_000_000_000),
        ];
        assert_eq!(
            known_good(
                Some(REQ_URL),
                Some(REQ_FILE),
                &locals,
                Some("gemma-4-26B-A4B-it-UD-Q6_K.gguf"),
                &runs,
                NO_STAMPS,
            ),
            Some("gemma-4-26B-A4B-it-UD-Q6_K.gguf".to_string()),
        );
        // Without a default, the largest proven file wins.
        assert_eq!(
            known_good(Some(REQ_URL), Some(REQ_FILE), &locals, None, &runs, NO_STAMPS),
            Some("gemma-4-26B-A4B-it-UD-Q8_K_XL.gguf".to_string()),
        );
    }

    // ── Speed gauge ────────────────────────────────────────────────────

    #[tokio::test]
    async fn dropped_http_connection_resumes_saved_bytes_with_range() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model.bin", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            for attempt in 0..2 {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    request.push(socket.read_u8().await.unwrap());
                }
                if attempt == 0 {
                    socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\nETag: \"fixture\"\r\n\r\nabc").await.unwrap();
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    // Dropping the socket truncates the promised response body.
                } else {
                    assert!(String::from_utf8_lossy(&request).to_lowercase().contains("range: bytes=3-"));
                    socket.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Length: 7\r\nContent-Range: bytes 3-9/10\r\nETag: \"fixture\"\r\n\r\ndefghij").await.unwrap();
                }
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let cancel = AtomicBool::new(false);
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(3)).build().unwrap();
        assert!(download_file_plain(&client, &url, &dest, &cancel, |_, _, _, _| {}).await.is_err());
        assert_eq!(std::fs::read(dir.path().join("model.bin.part")).unwrap(), b"abc");
        // New invocation/client simulates restarting the downloader process.
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(3)).build().unwrap();
        download_file_plain(&client, &url, &dest, &cancel, |_, _, _, _| {}).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"abcdefghij");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn idle_http_download_keeps_reporting_and_can_be_cancelled() {
        use std::time::Duration;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model.bin", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(socket.read_u8().await.unwrap());
            }
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1000000\r\n\r\nmodel")
                .await
                .unwrap();
            // Keep the body open without delivering any further chunks.
            tokio::time::sleep(Duration::from_secs(10)).await;
        });
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let cancel = AtomicBool::new(false);
        let mut samples = Vec::new();
        let result = tokio::time::timeout(
            Duration::from_secs(3),
            download_file_plain(
                &reqwest::Client::new(),
                &url,
                &dest,
                &cancel,
                |done, total, speed, percent| {
                    if done == 5 {
                        assert_eq!(total, 1_000_000);
                        assert!((percent - 0.0005).abs() < 1e-9);
                        samples.push(speed);
                        if samples.len() == 3 {
                            cancel.store(true, Ordering::Relaxed);
                        }
                    }
                },
            ),
        )
        .await;
        server.abort();
        assert_eq!(
            result.expect("cancellation must not wait for another body chunk"),
            Err("Download cancelled".to_string())
        );
        assert_eq!(samples.len(), 3);
        assert!(samples[0] > samples[1] && samples[1] > samples[2]);
        assert!(!dest.exists());
        assert_eq!(
            std::fs::read(dir.path().join("model.bin.part")).unwrap(),
            b"model"
        );
    }

    #[test]
    fn speed_smoothing_is_independent_of_poll_frequency_and_resume_offset() {
        use std::time::Duration;
        let t0 = Instant::now();
        let baseline = 8_000_000_000;
        let mut fast = SpeedGauge {
            last_at: t0,
            last_bytes: baseline,
            ema: Some(10_000_000.0),
        };
        let mut slow = SpeedGauge {
            last_at: t0,
            last_bytes: baseline,
            ema: Some(10_000_000.0),
        };
        for tick in 1..=40 {
            fast.sample_at(
                baseline + tick * 5_000_000,
                t0 + Duration::from_millis(tick * 250),
            );
        }
        for tick in 1..=10 {
            slow.sample_at(baseline + tick * 20_000_000, t0 + Duration::from_secs(tick));
        }
        assert!((fast.ema.unwrap() - slow.ema.unwrap()).abs() < 1.0);
        let active = fast.ema.unwrap();
        let stalled = fast.sample_at(baseline + 200_000_000, t0 + Duration::from_secs(40));
        assert!(
            stalled < active * 0.002,
            "a real stall must decay toward zero"
        );
    }

    /// The report that motivated this: the shown speed sagged for seconds
    /// and then leapt, because it was a lifetime average. The gauge rates
    /// each window and smooths, so it tracks NOW.
    #[test]
    fn the_gauge_rates_the_window_not_the_lifetime() {
        use std::time::Duration;
        let t0 = Instant::now();
        let mut gauge = SpeedGauge {
            last_at: t0,
            last_bytes: 0,
            ema: None,
        };
        // 10 MB in the first second: the first sample IS the window rate.
        let s1 = gauge.sample_at(10_000_000, t0 + Duration::from_secs(1));
        assert!((s1 - 10_000_000.0).abs() < 1.0, "{s1}");
        // A stalled second decays toward zero — a lifetime average would
        // have shown a healthy 5 MB/s while nothing arrived.
        let s2 = gauge.sample_at(10_000_000, t0 + Duration::from_secs(2));
        assert!(s2 < s1 * 0.8 && s2 > 0.0, "{s2}");
        // A 50 MB burst window rises but is smoothed, not spiked raw.
        let s3 = gauge.sample_at(60_000_000, t0 + Duration::from_secs(3));
        assert!(s3 > s2, "{s3} vs {s2}");
        assert!(s3 < 50_000_000.0, "{s3}");
    }

    #[test]
    fn a_zero_interval_sample_repeats_the_last_reading() {
        use std::time::Duration;
        let t0 = Instant::now();
        let mut gauge = SpeedGauge {
            last_at: t0,
            last_bytes: 0,
            ema: None,
        };
        let s1 = gauge.sample_at(5_000_000, t0 + Duration::from_secs(1));
        let s2 = gauge.sample_at(5_000_000, t0 + Duration::from_secs(1));
        assert_eq!(s1, s2);
    }

    // ── Parameter-size tokens ──────────────────────────────────────────

    #[test]
    fn param_size_tokens_read_sizes_not_quants() {
        assert_eq!(
            param_size_token("gemma-4-26B-A4B-it-UD-Q6_K.gguf").as_deref(),
            Some("26b")
        );
        assert_eq!(param_size_token("gemma-4-E4B-it-Q4_K_S.gguf").as_deref(), Some("e4b"));
        assert_eq!(
            param_size_token("Mixtral-8x7B-Instruct-v0.1-Q4_K_M.gguf").as_deref(),
            Some("8x7b")
        );
        assert_eq!(param_size_token("Qwen3.8-27B-UD-Q6_K_XL.gguf").as_deref(), Some("27b"));
        // Quant tokens never end in `b`, and a size-less name yields None.
        assert_eq!(param_size_token("mistral-nemo-instruct-2407-q8_0.gguf"), None);
    }

    #[test]
    fn infer_filename_from_url_requires_gguf() {
        assert_eq!(
            infer_filename_from_url("https://huggingface.co/org/repo/resolve/main/model.gguf"),
            Some("model.gguf".to_string()),
        );
        assert_eq!(
            infer_filename_from_url(
                "https://huggingface.co/org/repo/resolve/main/mmproj-model.gguf"
            ),
            Some("mmproj-model.gguf".to_string()),
        );
        assert_eq!(
            infer_filename_from_url("https://huggingface.co/org/repo/resolve/main/tokenizer.json"),
            None,
        );
    }

    // ── DownloadState / DownloadProgress serialization ─────────────────

    #[test]
    fn download_state_serializes_snake_case() {
        let json = serde_json::to_string(&DownloadState::Downloading).unwrap();
        assert_eq!(json, r#""downloading""#);

        let json = serde_json::to_string(&DownloadState::Complete).unwrap();
        assert_eq!(json, r#""complete""#);

        let json = serde_json::to_string(&DownloadState::Cancelled).unwrap();
        assert_eq!(json, r#""cancelled""#);
    }

    #[test]
    fn download_progress_round_trips() {
        let progress = DownloadProgress {
            model_id: "TextEmbedding".to_string(),
            model_name: "BGE-small".to_string(),
            filename: "model.onnx".to_string(),
            file_index: 1,
            file_count: 2,
            percent: 42.5,
            bytes_downloaded: 1000,
            bytes_total: 2000,
            speed: 500.0,
            state: DownloadState::Downloading,
            error: None,
        };
        let json = serde_json::to_string(&progress).unwrap();
        let parsed: DownloadProgress = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.model_id, "TextEmbedding");
        assert_eq!(parsed.state, DownloadState::Downloading);
        assert!((parsed.percent - 42.5).abs() < f64::EPSILON);
    }

    // ── ModelRole deserialization (used by Tauri command) ──────────────

    #[test]
    fn model_role_deserializes_from_string() {
        let role: ModelRole = serde_json::from_value(serde_json::json!("text_embedding")).unwrap();
        assert_eq!(role, ModelRole::TextEmbedding);

        let role: ModelRole = serde_json::from_value(serde_json::json!("vlm")).unwrap();
        assert_eq!(role, ModelRole::Vlm);

        let role: ModelRole = serde_json::from_value(serde_json::json!("clip")).unwrap();
        assert_eq!(role, ModelRole::Clip);

        let role: ModelRole = serde_json::from_value(serde_json::json!("chat_llm")).unwrap();
        assert_eq!(role, ModelRole::ChatLlm);
    }

    #[test]
    fn model_role_rejects_unknown() {
        let result: Result<ModelRole, _> = serde_json::from_value(serde_json::json!("banana"));
        assert!(result.is_err());
    }

    // ── resolve_model_path ─────────────────────────────────────────────

    #[test]
    fn resolve_relative_path() {
        let models_dir = PathBuf::from("/app/models");
        let result = resolve_model_path("embeddings/model.onnx", &models_dir);
        assert_eq!(result, PathBuf::from("/app/models/embeddings/model.onnx"));
    }

    #[test]
    fn resolve_absolute_path() {
        let models_dir = PathBuf::from("/app/models");
        let result = resolve_model_path("/custom/path/model.onnx", &models_dir);
        assert_eq!(result, PathBuf::from("/custom/path/model.onnx"));
    }

    #[test]
    fn legacy_download_stamp_retains_repo_attribution() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.gguf");
        std::fs::write(super::super::download_storage::stamp_path(&dest),
            br#"{"url":"https://example.com/model.gguf","size":100}"#).unwrap();
        assert_eq!(download_stamp_url(&dest).as_deref(), Some("https://example.com/model.gguf"));
        assert!(!super::super::download_storage::installed_matches(&dest, "https://example.com/model.gguf"));
    }

    #[test]
    fn selected_shard_expands_the_whole_model_and_keeps_companions() {
        let url = "https://huggingface.co/org/repo/resolve/main/BF16/model-00001-of-00003.gguf?download=true";
        let files = expand_selected_shards(vec![
            (url.into(), PathBuf::from("models/model-00001-of-00003.gguf")),
            ("https://example.com/mmproj.gguf".into(), PathBuf::from("models/mmproj-family.gguf")),
        ]).unwrap();
        assert_eq!(files.len(), 4);
        assert!(files[1].0.ends_with("/BF16/model-00002-of-00003.gguf?download=true"));
        assert_eq!(files[2].1, PathBuf::from("models/model-00003-of-00003.gguf"));
        assert_eq!(files[3].1, PathBuf::from("models/mmproj-family.gguf"));
        assert_eq!(expand_selected_shards(files.clone()).unwrap(), files, "already expanded plans must not duplicate shards");
    }

}
