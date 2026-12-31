//! Tauri commands for LLM operations
//!
//! These commands expose llama-server functionality to the frontend.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use futures_util::StreamExt;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;

use crate::fs::get_paths;
use crate::llm::loading::{LoadPresentation, LoadProgress, LoadTracker, LOAD_CANCELLED};
use crate::llm::engine_error::{
    build_report, classify_failure, tail_indicates_cuda_unavailable, tail_indicates_oom,
    EngineErrorContext,
    EngineErrorKind, EngineErrorReport,
};
use crate::llm::measure::Placement;
use crate::llm::structured::apply_structured_output;
use crate::llm::{
    ChatCompletionRequest, ChatCompletionResponse, ChatMessage, DraftConfig, LlamaClient,
    LlamaServer, ServerConfig, ServerStatus, SpeculationStatus, DEFAULT_DRAFT_N_MAX,
    LLAMA_BATCH_SIZE, SPEC_TYPE_MTP,
};
use crate::transparency::{
    preview_string, Category, Severity, TransparencyEmitter, TransparencyLogEntry,
};

/// Global state for the LLM server
pub struct LlmState {
    pub loads: LoadTracker,
    pub server: Arc<Mutex<Option<LlamaServer>>>,
    pub client: Arc<Mutex<Option<LlamaClient>>>,
    /// Remember the text LLM port so we can reuse it after VLM swap.
    /// This prevents port mismatches when requests are in-flight during swap.
    pub text_port: Arc<Mutex<Option<u16>>>,
    /// Slot count of the last text-LLM launch. swap_to_text_llm restores this
    /// so a story's per-character dialogue slot plan survives a VLM swap.
    pub text_n_parallel: Arc<Mutex<Option<u32>>>,
    /// request_id -> cancel signal for in-flight streaming generations.
    /// stream_completion owns entry lifecycle (insert on start, remove on every
    /// exit path); cancel_generation only sends on the sender it finds.
    pub cancellations: Arc<Mutex<std::collections::HashMap<String, tokio::sync::watch::Sender<bool>>>>,
}

impl Default for LlmState {
    fn default() -> Self {
        Self {
            loads: LoadTracker::default(),
            server: Arc::new(Mutex::new(None)),
            client: Arc::new(Mutex::new(None)),
            text_port: Arc::new(Mutex::new(None)),
            text_n_parallel: Arc::new(Mutex::new(None)),
            cancellations: Arc::new(Mutex::new(std::collections::HashMap::new())),
        }
    }
}

fn load_display_name(path: &str) -> String {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let name = if name.to_ascii_lowercase().ends_with(".gguf") { &name[..name.len() - 5] } else { name };
    let quant = regex::Regex::new(
        r"(?i)[-_.](?:(?:UD|imatrix)[-_.])?(?:I?Q[0-9]|BF16|FP16|FP32|F16|F32)",
    ).unwrap();
    let name = quant.find(name).map_or(name, |m| &name[..m.start()]);
    super::analysis_commands::derive_display_name(name).replace('_', " ")
}

fn emit_load_progress(app: &AppHandle, progress: &LoadProgress) {
    let _ = app.emit("model-load-progress", progress);
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm, Severity::Info, "model_load_progress",
            format!("Model load {}: {}", progress.phase, progress.model_name),
        ).with_details(json!(progress)),
    );
}

pub(crate) fn load_phase(app: &AppHandle, state: &LlmState, phase: &str) {
    if let Some(current) = state.loads.snapshot() {
        if let Some(progress) = state.loads.phase(&current.load_id, phase) {
            emit_load_progress(app, &progress);
        }
    }
}

/// All production model loads share admission, cancellation and phase events.
pub(crate) async fn with_model_load<T>(
    app: &AppHandle,
    state: &LlmState,
    model_path: &str,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    run_model_load(app, state, model_path, LoadPresentation::Dialog, work).await
}

/// A load the app starts on its own (launch-time image indexing). Same
/// admission and cancellation, but flagged `background` so the frontend shows
/// it in the indexing bar rather than the blocking loading dialog.
pub(crate) async fn with_background_model_load<T>(
    app: &AppHandle,
    state: &LlmState,
    model_path: &str,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    run_model_load(app, state, model_path, LoadPresentation::Background, work).await
}

/// The player asked for a model: an app-initiated load in flight (image
/// indexing) yields instead of refusing the player's load as concurrent.
/// Waits for its cleanup (process kill + tracker release) before returning.
async fn preempt_background_load(state: &LlmState) {
    let Some(load) = state.loads.snapshot().filter(|l| l.background) else {
        return;
    };
    if !state.loads.cancel(&load.load_id) {
        return;
    }
    log::info!("Cancelling background load of {} for a player load", load.model_name);
    for _ in 0..200 {
        if state.loads.snapshot().map_or(true, |l| l.load_id != load.load_id) {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
}

async fn run_model_load<T>(
    app: &AppHandle,
    state: &LlmState,
    model_path: &str,
    presentation: LoadPresentation,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    if !presentation.background() {
        preempt_background_load(state).await;
    }
    let session = state.loads.begin(
        load_display_name(model_path),
        presentation.background(),
        presentation.quiet(),
    )?;
    let mut progress = session.progress.clone();
    emit_load_progress(app, &progress);
    let result = match session.run(work).await {
        Some(result) => {
            progress.phase = "finished".into();
            result
        }
        None => {
            // Dropping work kills its locally owned child (kill_on_drop).
            // Also clean up a server published at the finish line.
            if let Some(server) = state.server.lock().await.take() {
                if let Err(error) = server.abort().await {
                    log::error!("{error}");
                }
            }
            *state.client.lock().await = None;
            progress.phase = "cancelled".into();
            log::info!("Model load cancelled: {}", progress.model_name);
            Err(LOAD_CANCELLED.into())
        }
    };
    state.loads.finish(&progress.load_id);
    emit_load_progress(app, &progress);
    result
}

#[tauri::command]
pub fn get_model_load_status(state: State<'_, LlmState>) -> Option<LoadProgress> {
    state.loads.snapshot()
}

#[tauri::command]
pub fn cancel_model_load(app: AppHandle, state: State<'_, LlmState>, load_id: String) -> bool {
    let cancelled = state.loads.cancel(&load_id);
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm, Severity::Info, "cancel_model_load", "Model load cancellation requested",
        ).with_details(json!({"load_id": load_id, "matched": cancelled})),
    );
    cancelled
}

/// Reject out-of-range slot ids instead of relying on llama-server's silent
/// modulo wrap (since ~b7900, `id_slot: 5` on a 4-slot server lands on slot 1
/// with no error — a misrouted dialogue request would clobber another slot's
/// KV cache invisibly).
async fn validate_slot(state: &LlmState, id_slot: Option<i32>) -> Result<(), String> {
    let Some(slot) = id_slot else {
        return Ok(());
    };
    if slot < 0 {
        return Err(format!("id_slot must be >= 0, got {slot}"));
    }
    let n_parallel = {
        let server = state.server.lock().await;
        server.as_ref().map(|s| s.config().n_parallel)
    };
    if let Some(n) = n_parallel {
        if slot as u32 >= n {
            return Err(format!(
                "id_slot {slot} out of range: server has {n} slots (0..{}). \
                 llama-server would silently wrap this to slot {} — refusing",
                n.saturating_sub(1),
                slot as u32 % n.max(1)
            ));
        }
    }
    Ok(())
}

fn compact_slots_snapshot(slots: Option<&Value>) -> Value {
    match slots {
        Some(Value::Array(items)) => Value::Array(
            items
                .iter()
                .map(|slot| {
                    let prompt = slot.get("prompt").and_then(Value::as_str);
                    let generated = slot.get("generated").and_then(Value::as_str);

                    json!({
                        "id": slot.get("id").cloned().unwrap_or(Value::Null),
                        "id_task": slot.get("id_task").cloned().unwrap_or(Value::Null),
                        "is_processing": slot.get("is_processing").cloned().unwrap_or(Value::Null),
                        "prompt_chars": prompt.map(str::len),
                        "prompt_preview": prompt.map(|text| preview_string(text, 160)),
                        "generated_chars": generated.map(str::len),
                        "cache_prompt": slot.pointer("/params/cache_prompt").cloned().unwrap_or(Value::Null),
                        "return_progress": slot.pointer("/params/return_progress").cloned().unwrap_or(Value::Null),
                    })
                })
                .collect(),
        ),
        Some(other) => json!({
            "unexpected_slots_payload": preview_string(&other.to_string(), 1000),
        }),
        None => Value::Null,
    }
}

/// Request to load a model
#[derive(Debug, Clone, serde::Deserialize)]
pub struct LoadModelRequest {
    /// Path to the GGUF model file (relative to models dir or absolute)
    pub model_path: String,
    /// Path to llama-server binary (optional, uses default if not provided)
    pub binary_path: Option<String>,
    /// Number of GPU layers (optional, auto-detect if not provided)
    pub n_gpu_layers: Option<u32>,
    /// Context size in tokens
    pub ctx_size: Option<u32>,
    /// Preferred port to bind to (e.g., reuse the text LLM port after VLM swap).
    /// Falls back to auto-select if the port is unavailable.
    #[serde(default)]
    pub preferred_port: Option<u16>,
    /// Total slot count override (minimum 4). Set by ensure_dialogue_slots when
    /// a story needs dedicated per-character dialogue slots (3 infra + N chars).
    #[serde(default)]
    pub n_parallel: Option<u32>,
    /// Where the load is shown and what it yields to. The launcher sends
    /// `quiet` for a story launch (the story loading screen reports it) and
    /// `background` when it loads a story's model ahead of Play.
    #[serde(default)]
    pub presentation: LoadPresentation,
}

/// A request-time override wins. Otherwise honor the persisted setting;
/// `-1` means let llama.cpp's fitter choose, while `0` is a real CPU-only
/// request and must not collapse back to auto.
fn resolve_gpu_layers(requested: Option<u32>, configured: i32) -> Option<u32> {
    requested.or_else(|| u32::try_from(configured).ok())
}

/// Infrastructure slots that always exist regardless of story size:
/// slot 0 scratch, slot 1 memory helpers, slot 2 compaction, slot 3 first
/// dialogue slot.
pub const MIN_N_PARALLEL: u32 = 4;

/// First dialogue slot. Characters are assigned slots
/// DIALOGUE_SLOT_BASE .. n_parallel-1 in CHARACTERS-block order.
pub const DIALOGUE_SLOT_BASE: u32 = 3;

/// Minimum gap between `llm-stream-progress` heartbeats. Prompt-progress
/// chunks arrive per ubatch (every 512 tokens); reasoning tokens arrive one at
/// a time. Both are throttled to this interval so a long prefill costs the
/// frontend a couple of events a second, not hundreds.
const STREAM_PROGRESS_EMIT_INTERVAL_MS: u128 = 400;

/// Emit an `engine-error` event for the global error dialog, paired with a
/// Transparency entry (Rule 5: no user-visible state change without a pane
/// record). The report is popup-safe; `llama_output_tail` carries the raw
/// evidence into the pane details only.
fn emit_engine_error(
    app: &AppHandle,
    report: &EngineErrorReport,
    request_id: Option<&str>,
    llama_output_tail: Option<&str>,
) {
    let severity = match report.kind {
        EngineErrorKind::OutOfMemory | EngineErrorKind::Crashed | EngineErrorKind::GpuDriver => {
            Severity::Warning
        }
        _ => Severity::Info,
    };
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            severity,
            "engine_error",
            format!(
                "Engine error ({:?}): {}",
                report.kind,
                preview_string(&report.user_message, 120)
            ),
        )
        .with_details(json!({
            "report": report,
            "request_id": request_id,
            "llama_output_tail": llama_output_tail,
            "log_file": get_paths()
                .logs_dir()
                .join("llama-server.log")
                .display()
                .to_string(),
        })),
    );

    let mut payload = serde_json::to_value(report).unwrap_or_else(|_| json!({}));
    if let Some(obj) = payload.as_object_mut() {
        obj.insert(
            "requestId".to_string(),
            request_id.map(Into::into).unwrap_or(Value::Null),
        );
    }
    let _ = app.emit("engine-error", payload);
}

/// Post-ready warmup probe: one non-streaming token on scratch slot 0.
///
/// Catches the observed Metal failure mode where the server OOMs during
/// warmup yet still answers 200 on /health — every subsequent decode fails
/// with HTTP 500 "Compute error." until relaunch. No deadline: verification
/// remains cancellable and process death is checked while the request waits.
async fn warmup_probe(client: &LlamaClient, server: &LlamaServer) -> Result<(), String> {
    let request = ChatCompletionRequest::new(vec![ChatMessage::user("Hi".to_string())])
        .with_max_tokens(1)
        .with_slot(0)
        .with_cache_prompt(false);

    tokio::select! {
        result = client.chat(&request) => result.map(|_| ()),
        error = server.wait_for_exit() => Err(error),
    }
}

/// How long a failed request waits for a dying llama-server to be reported
/// as exited. The process closes its sockets a moment before the system
/// reports the exit, so the request can fail while the process still looks
/// alive.
const EXIT_REPORT_GRACE: std::time::Duration = std::time::Duration::from_millis(500);

/// Classify a failure of a launched server (the warmup probe, or a request),
/// and return the output tail it was judged on.
///
/// Whether llama-server died is asked of the server, never read out of the
/// error text. A failure with no recognized cause waits [`EXIT_REPORT_GRACE`]
/// for the exit to show; a server the app stopped is never waited on and
/// never reads as a crash.
async fn classify_server_failure(server: &LlamaServer, error: &str) -> (EngineErrorKind, String) {
    let tail = server.output_tail().await;
    let exited = server.unexpected_exit().await.is_some();
    let kind = classify_failure(exited, &tail, Some(error));
    if exited || kind != EngineErrorKind::Other {
        return (kind, tail);
    }
    if server.unexpected_exit_within(EXIT_REPORT_GRACE).await.is_none() {
        return (kind, tail);
    }
    // It was dying: its last lines may have arrived since the first look.
    let tail = server.output_tail().await;
    (classify_failure(true, &tail, Some(error)), tail)
}

/// What a failed warmup probe is reported as.
async fn classify_warmup_failure(
    server: &LlamaServer,
    probe_error: &str,
) -> (EngineErrorKind, String) {
    let (kind, tail) = classify_server_failure(server, probe_error).await;
    let kind = match kind {
        // The probe failing right after a "ready" health check, with the
        // process still running, means the engine cannot compute at all —
        // treat an unrecognized failure as a compute error, not "other".
        EngineErrorKind::Other => EngineErrorKind::ComputeError,
        k => k,
    };
    (kind, tail)
}

/// Response from loading a model
#[derive(Debug, Clone, serde::Serialize)]
pub struct LoadModelResponse {
    pub success: bool,
    pub port: Option<u16>,
    pub model_name: Option<String>,
    pub error: Option<String>,
}

/// Get the current LLM server status
#[tauri::command]
pub async fn get_llm_status(state: State<'_, LlmState>) -> Result<ServerStatus, String> {
    let server = state.server.lock().await;

    match &*server {
        Some(s) => Ok(s.get_status().await),
        None => Ok(ServerStatus::default()),
    }
}

/// Load a model and start the llama-server
#[tauri::command]
pub async fn load_model(
    app: AppHandle,
    state: State<'_, LlmState>,
    request: LoadModelRequest,
) -> Result<LoadModelResponse, String> {
    load_model_internal(&app, &state, request).await
}

/// Internal model loading function (used by Tauri command and auto-load)
/// Map an engine failure to what the history should remember about it.
///
/// The distinction that matters: an OOM depends on topology and on what else
/// is running, while an unreadable model is a permanent fact about this
/// engine build and never worth retrying.
fn history_outcome(kind: EngineErrorKind) -> crate::llm::history::LoadOutcome {
    match kind {
        EngineErrorKind::OutOfMemory => crate::llm::history::LoadOutcome::OutOfMemory,
        EngineErrorKind::UnsupportedModel => crate::llm::history::LoadOutcome::Unsupported,
        _ => crate::llm::history::LoadOutcome::Failed,
    }
}

/// Write one entry to the local engine history.
///
/// Called on every load, success or failure. A failed load is the more
/// valuable record: an OOM is a measured ceiling for this model on this
/// hardware, which no estimate should later contradict.
fn record_engine_run(
    model_path: &Path,
    outcome: crate::llm::history::LoadOutcome,
    measured: Option<crate::llm::measure::MeasuredFootprint>,
    n_parallel: u32,
    per_slot_ctx: u32,
) {
    let budget = crate::llm::hardware::memory_budget();
    let run = crate::llm::history::EngineRun {
        model: model_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default(),
        file_bytes: std::fs::metadata(model_path).map(|m| m.len()).unwrap_or(0),
        backend: budget.history_backend(),
        llama_version: crate::llm::history::effective_llama_version(),
        n_parallel,
        per_slot_ctx,
        outcome,
        // Only a complete report is worth keeping; a partial one would
        // calibrate against a fraction of the real cost.
        measured: measured.filter(|m| m.complete),
        budget_bytes: budget.usable_bytes,
        at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
        completed_story: false,
    };
    crate::llm::history::record_run(run);
}

/// Mark the currently loaded chat model as having carried a story to its END.
///
/// Called by StoryPlayer's END finalize block. A completed story is the
/// strongest local endorsement a model can earn — stronger than a clean load
/// — and drives the "Completed a story" badge in the model selector. No-op
/// when no engine is running (nothing to credit).
#[tauri::command]
pub async fn record_story_completion(state: State<'_, LlmState>) -> Result<(), String> {
    let (model_path, n_parallel, per_slot_ctx) = {
        let server = state.server.lock().await;
        match server.as_ref() {
            Some(s) => {
                let config = s.config();
                (
                    config.model_path.clone(),
                    config.n_parallel,
                    config.ctx_size / config.n_parallel.max(1),
                )
            }
            None => return Ok(()),
        }
    };
    let budget = crate::llm::hardware::memory_budget();
    let run = crate::llm::history::EngineRun {
        model: model_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default(),
        file_bytes: std::fs::metadata(&model_path).map(|m| m.len()).unwrap_or(0),
        backend: budget.history_backend(),
        llama_version: crate::llm::history::effective_llama_version(),
        n_parallel,
        per_slot_ctx,
        outcome: crate::llm::history::LoadOutcome::Ok,
        measured: None,
        budget_bytes: budget.usable_bytes,
        at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
        completed_story: true,
    };
    log::info!("[run-history] story completed on {}", run.model);
    crate::llm::history::record_run(run);
    Ok(())
}

/// Resolve a model path the way every loader does: absolute as given,
/// otherwise relative to `models/`.
fn resolve_model_path(model_path: &str) -> PathBuf {
    get_paths().resolve_model_path(model_path)
}

/// Find a speculative-decoding head for this model, if the player wants one
/// and a matching one is installed.
///
/// Drop-in by design: any GGUF under `models/` whose metadata pairs with the
/// chosen model is used. Nothing needs to be configured, and a model with no
/// matching head simply runs without speculation.
fn resolve_draft(model_path: &Path) -> Option<DraftConfig> {
    if !crate::fs::get_settings().llm.speculative_decoding.enabled() {
        return None;
    }
    let draft_path = crate::llm::gguf::find_draft_for(model_path, &get_paths().models)?;
    Some(DraftConfig {
        model_path: draft_path,
        spec_type: SPEC_TYPE_MTP.to_string(),
        n_max: DEFAULT_DRAFT_N_MAX,
    })
}

/// Load a model, retrying once without speculative decoding if the first
/// attempt fails.
///
/// A draft head adds weights and a per-slot KV cache on top of an already
/// tight budget, so it widens the set of configurations that fail to load.
/// None of those failures are worth stranding the player over when the model
/// runs fine on its own — so a draft-enabled failure silently drops the head
/// and tries again, and only the second failure reaches the error dialog.
/// Exactly one retry: a model that is genuinely too large must still surface.
pub async fn load_model_internal(
    app: &AppHandle,
    state: &LlmState,
    request: LoadModelRequest,
) -> Result<LoadModelResponse, String> {
    let path = request.model_path.clone();
    let presentation = request.presentation;
    run_model_load(
        app,
        state,
        &path,
        presentation,
        load_model_with_retry(app, state, request),
    )
    .await
}

async fn load_model_with_retry(
    app: &AppHandle, state: &LlmState, request: LoadModelRequest,
) -> Result<LoadModelResponse, String> {
    let draft = resolve_draft(&resolve_model_path(&request.model_path));
    let Some(draft) = draft else {
        return load_model_attempt(app, state, request, None).await;
    };

    let draft_name = draft
        .model_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();

    let first = load_model_attempt(app, state, request.clone(), Some(draft)).await?;
    if first.success {
        return Ok(first);
    }

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Warning,
            "load_model",
            format!("Retrying without speculative decoding ({draft_name})"),
        )
        .with_details(json!({
            "draft_model": draft_name,
            "first_attempt_error": first.error,
        })),
    );

    load_model_attempt(app, state, request, None).await
}

async fn load_model_attempt(
    app: &AppHandle,
    state: &LlmState,
    request: LoadModelRequest,
    draft: Option<DraftConfig>,
) -> Result<LoadModelResponse, String> {
    // Stop any existing server
    {
        let mut server = state.server.lock().await;
        if let Some(s) = server.take() {
            let _ = s.stop().await;
        }
    }

    // Clear existing client
    {
        let mut client = state.client.lock().await;
        *client = None;
    }

    // A draft head means `load_model_internal` will retry without it, so this
    // attempt's failure is not yet the player's problem — stay off the error
    // dialog and let the retry decide.
    let retry_pending = draft.is_some();

    let model_path = resolve_model_path(&request.model_path);

    if !model_path.exists() {
        return Ok(LoadModelResponse {
            success: false,
            port: None,
            model_name: None,
            error: Some(format!("Model file not found: {}", model_path.display())),
        });
    }

    // A model the user put on the skip list after it took the app down is
    // refused outright; the message names where to un-skip it.
    if crate::fs::breadcrumb::is_skipped(&model_path) {
        return Ok(LoadModelResponse {
            success: false,
            port: None,
            model_name: None,
            error: Some(crate::fs::breadcrumb::skipped_message(&model_path)),
        });
    }
    // Held until this attempt returns: a llama-server load that kills the
    // app (not just the engine) is attributed to this file next launch.
    let _crumb = crate::fs::breadcrumb::begin("model_load", &model_path);

    // Resolve binary path
    let binary_path = match &request.binary_path {
        Some(p) => PathBuf::from(p),
        None => find_llama_server_binary()?,
    };

    if !binary_path.exists() {
        return Ok(LoadModelResponse {
            success: false,
            port: None,
            model_name: None,
            error: Some(format!(
                "llama-server binary not found: {}",
                binary_path.display()
            )),
        });
    }

    // Create server config
    // Use settings context_size as default if not specified in request
    let settings = crate::fs::get_settings();
    let per_slot_ctx = request.ctx_size.unwrap_or(settings.llm.context_size);
    let n_gpu_layers = resolve_gpu_layers(request.n_gpu_layers, settings.llm.gpu_layers);
    if settings.llm.gpu_layers < -1 && request.n_gpu_layers.is_none() {
        log::warn!(
            "Ignoring invalid settings.llm.gpu_layers={} (expected -1 or greater)",
            settings.llm.gpu_layers
        );
    }
    // Parallel slots:
    //   slot 0 — scratch / infrastructure work
    //   slot 1 — memory query helpers, scoring, short one-shot calls
    //   slot 2 — memory compaction (raw moments → character-voiced statements)
    //   slot 3+ — dialogue, one slot per story character (assigned at story
    //             load by ensure_dialogue_slots; minimum one dialogue slot)
    // llama-server divides ctx_size evenly across slots, so we multiply
    // to give each slot the full configured context.
    let n_parallel: u32 = request.n_parallel.unwrap_or(MIN_N_PARALLEL).max(MIN_N_PARALLEL);
    let config = ServerConfig {
        binary_path,
        model_path: model_path.clone(),
        port: request.preferred_port.unwrap_or(0), // Reuse port if provided, else auto-select
        n_gpu_layers,
        ctx_size: per_slot_ctx * n_parallel,
        n_parallel,
        cont_batching: true,
        // KV cache persistence to disk is disabled by default — the files are
        // hundreds of MB to GB and slow to write. In-memory cache_prompt: true
        // on each request handles turn-to-turn prefix reuse without disk I/O.
        slot_save_path: None,
        mmproj_path: None,
        image_tokens: None,
        draft,
        fit_target_mib: crate::llm::hardware::simulated_fit_target_mib(),
    };

    // Create and start server
    let llama_server = LlamaServer::new(config);

    // Launch visibility (Transparency Pane): the resolved binary matters —
    // a models/ override silently shadows the bundled sidecar, which is
    // exactly the kind of divergence that hides version bugs in dev.
    let model_file = model_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| request.model_path.clone());
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "load_model",
            format!(
                "Launching llama-server: {} ({} slots, ctx {}/slot)",
                model_file, n_parallel, per_slot_ctx
            ),
        )
        .with_details(json!({
            "resolved_binary": llama_server.config().binary_path.display().to_string(),
            "model_path": model_path.display().to_string(),
            "n_gpu_layers": n_gpu_layers,
            "n_parallel": n_parallel,
            "per_slot_ctx": per_slot_ctx,
            "total_ctx": per_slot_ctx * n_parallel,
            "preferred_port": request.preferred_port,
            // Developer knob (AGENTIC_FIT_TARGET_MIB); null in normal use.
            "fit_target_mib": llama_server.config().fit_target_mib,
        })),
    );

    let launch_started = Instant::now();
    load_phase(app, state, "starting");
    match llama_server.start_with_progress(&|phase| load_phase(app, state, phase)).await {
        Ok(()) => {
            let port = llama_server.get_port().await;
            let model_name = model_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string());

            // Warmup probe: /health can report 200 while the Metal backend is
            // in a permanent error state from an OOM during warmup (observed
            // on b10173 — every decode then 500s). One real token on scratch
            // slot 0 proves the model actually computes before we declare
            // success and before any story dialogue can hit the broken state.
            if let Some(p) = port {
                let probe_client = LlamaClient::for_verification(p);
                if let Err(probe_err) = warmup_probe(&probe_client, &llama_server).await {
                    let (kind, tail) = classify_warmup_failure(&llama_server, &probe_err).await;
                    let report = build_report(
                        kind,
                        model_name.clone(),
                        EngineErrorContext::Warmup,
                        &tail,
                        Some(&probe_err),
                    );
                    record_engine_run(
                        &model_path,
                        history_outcome(kind),
                        Some(llama_server.measured_footprint()),
                        n_parallel,
                        per_slot_ctx,
                    );
                    let _ = llama_server.stop().await;
                    if !retry_pending {
                        emit_engine_error(app, &report, None, Some(&tail));
                    }
                    return Ok(LoadModelResponse {
                        success: false,
                        port: None,
                        model_name,
                        error: Some(report.user_message),
                    });
                }

                // Probe passed, but allocation-failure lines in the tail mean
                // memory is right at the edge (e.g. partial offload weirdness).
                // Warn in the pane; don't block.
                let tail = llama_server.output_tail().await;
                if tail_indicates_oom(&tail) {
                    let _ = app.emit_transparency_log(
                        TransparencyLogEntry::new(
                            Category::Llm,
                            Severity::Warning,
                            "load_model",
                            "Model loaded, but llama-server reported memory pressure during startup"
                                .to_string(),
                        )
                        .with_details(json!({
                            "llama_output_tail": tail,
                            "model_name": model_name,
                        })),
                    );
                }
                // CUDA came up with no device. Normal on a PC without an
                // NVIDIA card (the x64 build carries the backend for
                // everyone); on a PC that has one it means the driver, and the
                // engine would otherwise serve every reply from the CPU with
                // nothing to say why.
                if tail_indicates_cuda_unavailable(&tail) {
                    report_gpu_driver_problem(&app, model_name.clone(), Some(&tail));
                }
            }

            // Speculation has to be read back from llama-server's own log
            // rather than assumed from the flags: it can decline a draft head
            // and keep serving at normal speed, and a silently-inactive
            // speedup is exactly the kind of thing that goes unnoticed.
            // Every successful load is a free datapoint: the engine already
            // printed what it allocated, so the next fit estimate for this
            // model can be a fact rather than a formula.
            let measured = llama_server.measured_footprint();
            record_engine_run(
                &model_path,
                crate::llm::history::LoadOutcome::Ok,
                Some(measured.clone()),
                n_parallel,
                per_slot_ctx,
            );

            let speculation = llama_server.speculation_status().await;
            let draft_name = llama_server.config().draft.as_ref().and_then(|d| {
                d.model_path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
            });
            let speculation_note = match speculation {
                SpeculationStatus::Active => format!(
                    ", speculative decoding via {}",
                    draft_name.clone().unwrap_or_default()
                ),
                SpeculationStatus::Refused => {
                    ", speculative decoding declined by the engine".to_string()
                }
                SpeculationStatus::Unknown => {
                    ", speculative decoding requested (engine did not report)".to_string()
                }
                SpeculationStatus::NotRequested => String::new(),
            };
            // Where the model ended up, in llama.cpp's own words. A load that
            // left part of itself in system RAM works, but slower — the
            // player should not have to infer that from reply speed.
            let placement_note = match measured.placement {
                Placement::ExpertSpill => {
                    "; part of the model runs from system RAM — replies are slower"
                }
                Placement::DenseSpill => {
                    "; some of the model's layers run on the CPU — replies are slower"
                }
                Placement::Full | Placement::Unknown => "",
            };

            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(
                    Category::Llm,
                    if speculation == SpeculationStatus::Refused
                        || !placement_note.is_empty()
                    {
                        Severity::Warning
                    } else {
                        Severity::Safe
                    },
                    "load_model",
                    format!(
                        "Model ready on port {} ({:.1}s){}{}",
                        port.unwrap_or(0),
                        launch_started.elapsed().as_secs_f32(),
                        speculation_note,
                        placement_note
                    ),
                )
                .with_details(json!({
                    "port": port,
                    "elapsed_ms": launch_started.elapsed().as_millis() as u64,
                    "model_name": model_name,
                    "speculation": speculation,
                    "draft_model": draft_name,
                    // What it actually cost, straight from llama.cpp.
                    "measured_weights_bytes": measured.weights_bytes,
                    "measured_kv_bytes": measured.kv_bytes,
                    "measured_overhead_bytes": measured.overhead_bytes(),
                    "measured_total_bytes": measured.total_bytes(),
                    "measured_device_bytes": measured.device_bytes,
                    "measured_host_bytes": measured.host_bytes,
                    "placement": measured.placement,
                    "measured_complete": measured.complete,
                })),
            );

            // Store server
            {
                let mut server = state.server.lock().await;
                *server = Some(llama_server);
            }

            // Create client and remember the port for stable reuse after VLM swap
            if let Some(p) = port {
                let mut client = state.client.lock().await;
                *client = Some(LlamaClient::new(p));

                let mut text_port = state.text_port.lock().await;
                *text_port = Some(p);
            }

            // Remember slot count so swap_to_text_llm restores the same plan
            {
                let mut text_n_parallel = state.text_n_parallel.lock().await;
                *text_n_parallel = Some(n_parallel);
            }

            // Persist the last successfully loaded text model so VLM analysis
            // can swap back to it when story playback begins.
            crate::fs::update_settings(|settings| {
                settings.llm.model_path = Some(request.model_path.clone());
            })
            .map_err(|e| format!("Failed to persist selected model: {}", e))?;

            Ok(LoadModelResponse {
                success: true,
                port,
                model_name,
                error: None,
            })
        }
        Err(e) => {
            // The startup message no longer embeds the stderr tail — snapshot
            // it here so the Transparency entry carries the raw evidence.
            let tail = llama_server.output_tail().await;
            // A start can fail without the process dying (no binary, no free
            // port) and the load loop reports a death it saw; the server
            // knows which this was. A cancelled load never gets here: its
            // future is dropped.
            let exited = llama_server.unexpected_exit().await.is_some();
            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(
                    Category::Llm,
                    Severity::Warning,
                    "load_model",
                    format!("Model load failed: {}", preview_string(&e, 120)),
                )
                .with_details(json!({
                    "error": e,
                    "process_exited": exited,
                    "llama_output_tail": tail,
                    "elapsed_ms": launch_started.elapsed().as_millis() as u64,
                    "log_file": get_paths()
                        .logs_dir()
                        .join("llama-server.log")
                        .display()
                        .to_string(),
                })),
            );
            let kind = classify_failure(exited, &tail, Some(&e));
            record_engine_run(
                &model_path,
                history_outcome(kind),
                Some(llama_server.measured_footprint()),
                n_parallel,
                per_slot_ctx,
            );
            if kind != EngineErrorKind::Other && !retry_pending {
                let report = build_report(
                    kind,
                    model_file.clone().into(),
                    EngineErrorContext::Load,
                    &tail,
                    Some(&e),
                );
                emit_engine_error(app, &report, None, Some(&tail));
            }
            Ok(LoadModelResponse {
                success: false,
                port: None,
                model_name: None,
                error: Some(e),
            })
        }
    }
}

/// Unload the current model and stop the server
#[tauri::command]
pub async fn unload_model(state: State<'_, LlmState>) -> Result<(), String> {
    // Stop server
    {
        let mut server = state.server.lock().await;
        if let Some(s) = server.take() {
            s.stop().await?;
        }
    }

    // Clear client
    {
        let mut client = state.client.lock().await;
        *client = None;
    }

    Ok(())
}

/// Send a chat completion request
#[tauri::command]
pub async fn chat_completion(
    app: AppHandle,
    state: State<'_, LlmState>,
    messages: Vec<ChatMessage>,
    temperature: Option<f32>,
    max_tokens: Option<u32>,
) -> Result<ChatCompletionResponse, String> {
    // Guard scoped, not held across the request — see stream_completion.
    let client = {
        let guard = state.client.lock().await;
        guard
            .as_ref()
            .ok_or_else(|| "No model loaded".to_string())?
            .clone()
    };

    let settings = crate::fs::get_settings();
    let thinking_budget = settings.llm.thinking_budget;

    let mut request = ChatCompletionRequest::new(messages.clone());

    if let Some(temp) = temperature {
        request = request.with_temperature(temp);
    }

    // Add thinking_budget on top of max_tokens so reasoning doesn't eat into response
    let effective_max = max_tokens.map(|t| t + thinking_budget);
    if let Some(tokens) = effective_max {
        request = request.with_max_tokens(tokens);
    }

    // Log request
    let message_preview = messages
        .last()
        .map(|m| preview_string(&m.content, 50))
        .unwrap_or_default();
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "chat_completion",
            format!(
                "Request: \"{}\" ({} messages)",
                message_preview,
                messages.len()
            ),
        )
        .with_details(json!({
            "message_count": messages.len(),
            "temperature": temperature,
            "max_tokens": max_tokens,
            "thinking_budget": thinking_budget,
            "effective_max_tokens": effective_max,
            "last_message_preview": message_preview,
        })),
    );

    let start = Instant::now();
    let result = client.chat(&request).await;
    let duration_ms = start.elapsed().as_millis();

    // Log response
    match &result {
        Ok(response) => {
            let content = response.content().unwrap_or("");
            let reasoning = response.reasoning_content();
            let tokens = response
                .usage
                .as_ref()
                .map(|u| u.completion_tokens)
                .unwrap_or(0);
            let reasoning_len = reasoning.map(|r| r.len()).unwrap_or(0);
            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(
                    Category::Llm,
                    Severity::Safe,
                    "chat_completion",
                    format!(
                        "Response: {} tokens, {:.1}s{}",
                        tokens,
                        duration_ms as f64 / 1000.0,
                        if reasoning_len > 0 {
                            format!(" (thinking: {} chars)", reasoning_len)
                        } else {
                            String::new()
                        }
                    ),
                )
                .with_details(json!({
                    "tokens": tokens,
                    "duration_ms": duration_ms,
                    "response_preview": preview_string(content, 200),
                    "reasoning_preview": reasoning.map(|r| preview_string(r, 200)),
                    "finish_reason": response.choices.first().and_then(|c| c.finish_reason.clone()),
                })),
            );
        }
        Err(e) => {
            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(
                    Category::Llm,
                    Severity::Safe,
                    "chat_completion",
                    format!("Error: {}", preview_string(e, 100)),
                )
                .with_details(json!({
                    "error": e,
                    "duration_ms": duration_ms,
                })),
            );
        }
    }

    result
}

/// The error every cancelled non-streaming LLM call surfaces — ONE sentinel
/// for all of them, so every caller can share one "is this a cancellation?"
/// check. Callers treat it as a clean postponement, never a failure.
/// (Streams don't need it: they cancel through their own terminal
/// `llm-stream-done { cancelled: true }` event.)
pub const GENERATION_CANCELLED: &str = "generation-cancelled";

/// Resolves when the cancel signal fires. A dropped sender is NOT a cancel —
/// park forever and let the request branch win the select.
async fn wait_cancelled(mut rx: tokio::sync::watch::Receiver<bool>) {
    loop {
        if *rx.borrow() {
            return;
        }
        if rx.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

/// Race a request future against `cancel_generation(request_id)`.
///
/// THE way to make a non-streaming LLM call interruptible — used by
/// `simple_completion` and `compact_memories`, and meant for any future
/// helper call that must yield the GPU when the player decides something.
/// Registers `request_id` in the same cancel registry the streaming path
/// uses; on cancel the future is dropped, which closes its HTTP connection —
/// llama-server stops that slot's decode within one step and the slot's KV
/// cache survives, so a re-run's prefill is mostly cached. The registry entry
/// is removed on every exit path. Returns `None` when cancelled.
pub(crate) async fn run_cancellable<T>(
    state: &LlmState,
    request_id: &str,
    fut: impl std::future::Future<Output = T>,
) -> Option<T> {
    let cancel_rx = {
        let (tx, rx) = tokio::sync::watch::channel(false);
        state
            .cancellations
            .lock()
            .await
            .insert(request_id.to_string(), tx);
        rx
    };
    let outcome = tokio::select! {
        res = fut => Some(res),
        () = wait_cancelled(cancel_rx) => None,
    };
    state.cancellations.lock().await.remove(request_id);
    outcome
}

/// Simple completion helper - send a prompt and get a response.
///
/// With `request_id`, the call registers in the same cancel registry the
/// streaming path uses, so `cancel_generation` can abort it mid-flight —
/// used by helper work (e.g. the wheel fill) that must yield the GPU the
/// moment the player makes a decision. Dropping the in-flight HTTP request
/// stops llama-server's decode within one step; the slot's KV survives.
#[tauri::command]
pub async fn simple_completion(
    app: AppHandle,
    state: State<'_, LlmState>,
    prompt: String,
    system_prompt: Option<String>,
    temperature: Option<f32>,
    max_tokens: Option<u32>,
    id_slot: Option<i32>,
    cache_prompt: Option<bool>,
    response_format: Option<serde_json::Value>,
    request_id: Option<String>,
) -> Result<String, String> {
    validate_slot(&state, id_slot).await?;

    // Guard scoped, not held across the request — see stream_completion.
    let client = {
        let guard = state.client.lock().await;
        guard
            .as_ref()
            .ok_or_else(|| "No model loaded".to_string())?
            .clone()
    };

    let settings = crate::fs::get_settings();
    let thinking_budget = settings.llm.thinking_budget;

    let mut messages = vec![];

    if let Some(ref sys) = system_prompt {
        messages.push(ChatMessage::system(sys.clone()));
    }

    messages.push(ChatMessage::user(prompt.clone()));

    let mut request = ChatCompletionRequest::new(messages);

    if let Some(temp) = temperature {
        request = request.with_temperature(temp);
    }

    if let Some(slot) = id_slot {
        request = request.with_slot(slot);
    }

    if let Some(cache) = cache_prompt {
        request = request.with_cache_prompt(cache);
    }

    // The grammar gate: attaches the caller's schema when the switch is on and
    // sets max_tokens (thinking headroom only without a grammar).
    let (request, structured) = apply_structured_output(
        request,
        response_format.clone(),
        max_tokens,
        thinking_budget,
        settings.llm.json_grammar,
    );
    let effective_max = structured.effective_max_tokens;

    // Log request
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "simple_completion",
            format!(
                "Request: \"{}\" ({} chars, slot {:?})",
                preview_string(&prompt, 50),
                prompt.len(),
                request.id_slot
            ),
        )
        .with_details(json!({
            "prompt_preview": preview_string(&prompt, 200),
            "prompt_length": prompt.len(),
            "system_prompt_preview": system_prompt.as_ref().map(|s| preview_string(s, 200)),
            "system_prompt_length": system_prompt.as_ref().map(|s| s.len()),
            "temperature": temperature,
            "max_tokens": max_tokens,
            "thinking_budget": structured.thinking_budget_added,
            "effective_max_tokens": effective_max,
            "thinking_disabled_reason": structured.thinking_disabled_reason(),
            "id_slot": request.id_slot,
            "cache_prompt": request.cache_prompt,
            "json_grammar": settings.llm.json_grammar,
            "response_format_offered": response_format.is_some(),
            "response_format": request.response_format,
        })),
    );

    let start = Instant::now();
    let result = match request_id {
        Some(ref rid) => match run_cancellable(&state, rid, client.chat(&request)).await {
            Some(res) => res,
            None => {
                let _ = app.emit_transparency_log(
                    TransparencyLogEntry::new(
                        Category::Llm,
                        Severity::Safe,
                        "simple_completion",
                        format!(
                            "Completion cancelled after {:.1}s — the player decided; GPU released",
                            start.elapsed().as_millis() as f64 / 1000.0
                        ),
                    )
                    .with_details(json!({ "request_id": rid, "id_slot": id_slot })),
                );
                return Err(GENERATION_CANCELLED.to_string());
            }
        },
        None => client.chat(&request).await,
    };
    let duration_ms = start.elapsed().as_millis();

    match result {
        Ok(response) => {
            let content = response.content().unwrap_or("").to_string();
            let reasoning = response.reasoning_content();
            let tokens = response
                .usage
                .as_ref()
                .map(|u| u.completion_tokens)
                .unwrap_or(0);
            let reasoning_len = reasoning.map(|r| r.len()).unwrap_or(0);

            // Log success
            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(
                    Category::Llm,
                    Severity::Safe,
                    "simple_completion",
                    format!(
                        "Response: {} tokens, {:.1}s{}",
                        tokens,
                        duration_ms as f64 / 1000.0,
                        if reasoning_len > 0 {
                            format!(" (thinking: {} chars)", reasoning_len)
                        } else {
                            String::new()
                        }
                    ),
                )
                .with_details(json!({
                    "tokens": tokens,
                    "duration_ms": duration_ms,
                    "response_preview": preview_string(&content, 200),
                    "response_length": content.len(),
                    "reasoning_preview": reasoning.map(|r| preview_string(r, 200)),
                    "reasoning_length": reasoning_len,
                    "finish_reason": response.choices.first().and_then(|c| c.finish_reason.clone()),
                })),
            );

            if content.is_empty() {
                Err("No content in response".to_string())
            } else {
                Ok(content)
            }
        }
        Err(e) => {
            // Classify for severity + evidence; callers of simple_completion
            // degrade quietly by design (scoring, memory helpers, media picks),
            // so no engine-error dialog is raised here — an engine-wide failure
            // will also hit the dialogue path, which raises it.
            let (report, output_tail) = classify_stream_error(&state, &e, id_slot).await;
            let severity = match report.kind {
                EngineErrorKind::OutOfMemory | EngineErrorKind::Crashed => Severity::Warning,
                _ => Severity::Safe,
            };
            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(
                    Category::Llm,
                    severity,
                    "simple_completion",
                    format!("Error: {}", preview_string(&e, 100)),
                )
                .with_details(json!({
                    "error": e,
                    "kind": report.kind,
                    "llama_output_tail": output_tail,
                    "duration_ms": duration_ms,
                })),
            );
            Err(e)
        }
    }
}

/// Raise the "update your NVIDIA driver" dialog when, and only when, this PC
/// has an NVIDIA GPU the engine cannot use. `NotNvidia` is silent.
///
/// `evidence` is llama-server's tail when the call comes from a load (CUDA
/// initialised with no device); the driver probe alone is the evidence for
/// the startup check.
fn report_gpu_driver_problem(app: &AppHandle, model_name: Option<String>, evidence: Option<&str>) {
    use crate::llm::hardware::{nvidia_driver_status, NvidiaDriverStatus, MIN_NVIDIA_DRIVER_MAJOR};

    let status = nvidia_driver_status();
    let detail = match &status {
        NvidiaDriverStatus::NotNvidia => return,
        NvidiaDriverStatus::TooOld { gpu, driver, required } => {
            format!("{gpu}: driver {driver} is older than the {required} series the engine needs.")
        }
        NvidiaDriverStatus::DriverMissing { gpu } => {
            format!("{gpu} is installed but no NVIDIA driver answered — install the current driver.")
        }
        // The driver is new enough on paper yet CUDA still found no device;
        // updating to the current driver is still the fix that works.
        NvidiaDriverStatus::Ok { gpu, driver } => {
            format!("{gpu}: the engine could not use the GPU on driver {driver}.")
        }
    };
    let mut report = build_report(
        EngineErrorKind::GpuDriver,
        model_name,
        EngineErrorContext::Load,
        "",
        None,
    );
    // The popup-safe evidence: the probe's verdict, plus the one or two
    // llama-server lines that show CUDA coming up empty when there are any.
    let mut summary = vec![format!(
        "{detail} Required: NVIDIA driver {MIN_NVIDIA_DRIVER_MAJOR} or newer."
    )];
    if let Some(tail) = evidence {
        summary.extend(
            tail.lines()
                .filter(|line| tail_indicates_cuda_unavailable(line))
                .take(2)
                .map(|line| line.trim().chars().take(200).collect::<String>()),
        );
    }
    report.technical_summary = summary.join("\n");
    emit_engine_error(app, &report, None, evidence);
}

/// Startup check: can the engine use this PC's NVIDIA GPU at all?
///
/// Runs `nvidia-smi` (and, when that fails on Windows, asks Windows whether an
/// NVIDIA adapter exists). Logs the answer to the Transparency Pane and raises
/// the engine-error dialog for a too-old or missing driver, so a player learns
/// about it before the first slow reply rather than after.
#[tauri::command]
pub async fn check_gpu_driver(app: AppHandle) -> crate::llm::hardware::NvidiaDriverStatus {
    use crate::llm::hardware::{nvidia_driver_status, NvidiaDriverStatus};

    let status = tokio::task::spawn_blocking(nvidia_driver_status)
        .await
        .unwrap_or(NvidiaDriverStatus::NotNvidia);
    let (severity, message) = match &status {
        NvidiaDriverStatus::NotNvidia => (Severity::Info, "No NVIDIA GPU detected".to_string()),
        NvidiaDriverStatus::Ok { gpu, driver } => {
            (Severity::Info, format!("NVIDIA driver {driver} on {gpu} — new enough for the bundled engine"))
        }
        NvidiaDriverStatus::TooOld { gpu, driver, required } => (
            Severity::Warning,
            format!("NVIDIA driver {driver} on {gpu} is too old — the engine needs {required}+ and will run on the CPU"),
        ),
        NvidiaDriverStatus::DriverMissing { gpu } => (
            Severity::Warning,
            format!("{gpu} has no working NVIDIA driver — the engine will run on the CPU"),
        ),
    };
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(Category::Llm, severity, "gpu_driver", message)
            .with_details(json!({ "status": status })),
    );
    if !matches!(status, NvidiaDriverStatus::NotNvidia | NvidiaDriverStatus::Ok { .. }) {
        report_gpu_driver_problem(&app, None, None);
    }
    status
}

/// Dev-only: fabricate an `engine-error` event to drive the error dialog and
/// recovery UI without actually crashing the engine. Rejected in release
/// builds (the command stays registered so the frontend call site is stable).
#[tauri::command]
pub async fn dev_emit_engine_error(app: AppHandle, kind: String) -> Result<(), String> {
    #[cfg(not(debug_assertions))]
    {
        let _ = (app, kind);
        Err("dev_emit_engine_error is only available in debug builds".to_string())
    }
    #[cfg(debug_assertions)]
    {
        let kind = match kind.as_str() {
            "out_of_memory" => EngineErrorKind::OutOfMemory,
            "compute_error" => EngineErrorKind::ComputeError,
            "context_exceeded" => EngineErrorKind::ContextExceeded,
            "crashed" => EngineErrorKind::Crashed,
            "gpu_driver" => EngineErrorKind::GpuDriver,
            _ => EngineErrorKind::Other,
        };
        let report = build_report(
            kind,
            Some("dev-fake-model.gguf".to_string()),
            EngineErrorContext::Dialogue,
            "error: Insufficient Memory (00000008:kIOGPUCommandBufferCallbackErrorOutOfMemory)",
            None,
        );
        emit_engine_error(&app, &report, None, None);
        Ok(())
    }
}

/// Cancel an in-flight streaming generation by request id.
///
/// Dropping the SSE stream closes the HTTP connection; llama-server's
/// `should_stop` check then ends the slot's decode task within one step
/// (verified against the pinned build — the slot's KV cache is untouched).
/// Returns whether a matching in-flight generation was found. Fire-and-forget
/// safe: a miss (already completed / never started) is a normal outcome.
#[tauri::command]
pub async fn cancel_generation(
    app: AppHandle,
    state: State<'_, LlmState>,
    request_id: String,
) -> Result<bool, String> {
    let found = {
        let cancellations = state.cancellations.lock().await;
        match cancellations.get(&request_id) {
            // Entry stays in the map: stream_completion owns cleanup.
            Some(tx) => tx.send(true).is_ok(),
            None => false,
        }
    };

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "cancel_generation",
            if found {
                "Generation cancel requested".to_string()
            } else {
                "Generation cancel requested (no matching in-flight request)".to_string()
            },
        )
        .with_details(json!({
            "request_id": request_id,
            "found": found,
        })),
    );

    Ok(found)
}

/// Classify a streaming failure into a popup-safe report plus the stderr
/// tail snapshot for Transparency details.
///
/// This replaces the old `stream_error_with_diagnostics`, which appended the
/// 200-line stderr tail to the error string — that blob flowed through
/// `llm-stream-error` into the story text box and rendered as dialogue.
/// Raw engine output now stays in the engine log + Transparency Pane only.
///
/// Nothing watches llama-server between requests, so this is also where a
/// mid-story crash is found: the request fails, and the server says whether
/// its process died. Every deliberate stop takes the server out of the state
/// first, so a request cut off by one finds no server here (or the live
/// replacement) and is not a crash.
async fn classify_stream_error(
    state: &LlmState,
    error: &str,
    id_slot: Option<i32>,
) -> (EngineErrorReport, Option<String>) {
    let (kind, output_tail, model_name) = {
        let server = state.server.lock().await;
        match server.as_ref() {
            Some(server) => {
                let (kind, tail) = classify_server_failure(server, error).await;
                let name = server
                    .config()
                    .model_path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string());
                (kind, (!tail.trim().is_empty()).then_some(tail), name)
            }
            None => (classify_failure(false, "", Some(error)), None, None),
        }
    };

    let tail = output_tail.as_deref().unwrap_or("");
    let context = if matches!(id_slot, Some(s) if s >= DIALOGUE_SLOT_BASE as i32) {
        EngineErrorContext::Dialogue
    } else {
        EngineErrorContext::Helper
    };
    let report = build_report(kind, model_name, context, tail, Some(error));
    (report, output_tail)
}

/// The error string surfaced to the requesting caller: the short user
/// message for recognized failures, the original (tail-free) error otherwise.
fn surfaced_stream_error(report: &EngineErrorReport, original: &str) -> String {
    if report.kind == EngineErrorKind::Other {
        original.to_string()
    } else {
        report.user_message.clone()
    }
}

/// Streaming completion - emits tokens as events for real-time display
#[tauri::command]
pub async fn stream_completion(
    app: AppHandle,
    state: State<'_, LlmState>,
    prompt: String,
    system_prompt: Option<String>,
    temperature: Option<f32>,
    max_tokens: Option<u32>,
    request_id: String,
    id_slot: Option<i32>,
    cache_prompt: Option<bool>,
    response_format: Option<serde_json::Value>,
) -> Result<(), String> {
    validate_slot(&state, id_slot).await?;

    // Scope the guard — the clone is what we stream with. Holding the mutex
    // across the stream would serialize every other LLM call (slot-1 helpers,
    // other characters' dialogue slots) behind this one generation, which is
    // exactly what the per-slot design exists to avoid.
    let client = {
        let guard = state.client.lock().await;
        guard
            .as_ref()
            .ok_or_else(|| "No model loaded".to_string())?
            .clone()
    };

    let settings = crate::fs::get_settings();
    let thinking_budget = settings.llm.thinking_budget;

    let mut messages = vec![];

    if let Some(ref sys) = system_prompt {
        messages.push(ChatMessage::system(sys.clone()));
    }

    messages.push(ChatMessage::user(prompt.clone()));

    let mut request = ChatCompletionRequest::new(messages)
        .with_return_progress(true)
        .with_repeat_penalty(1.15, Some(128));

    if let Some(temp) = temperature {
        request = request.with_temperature(temp);
    }

    if let Some(slot) = id_slot {
        request = request.with_slot(slot);
    }

    if let Some(cache) = cache_prompt {
        request = request.with_cache_prompt(cache);
    }

    // The grammar gate (see llm::structured): the caller's schema rides along
    // when the switch is on; thinking headroom is added only without one.
    let (request, structured) = apply_structured_output(
        request,
        response_format.clone(),
        max_tokens,
        thinking_budget,
        settings.llm.json_grammar,
    );
    let effective_max = structured.effective_max_tokens;

    let requested_slot = request.id_slot;
    let requested_cache_prompt = request.cache_prompt;
    let slots_before = client.get_slots().await.ok();

    // Log request
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "stream_completion",
            format!(
                "Streaming request: \"{}\" ({} chars)",
                preview_string(&prompt, 50),
                prompt.len()
            ),
        )
        .with_details(json!({
            "request_id": request_id,
            "prompt_preview": preview_string(&prompt, 200),
            "prompt_length": prompt.len(),
            "system_prompt_length": system_prompt.as_ref().map(|s| s.len()),
            "temperature": temperature,
            "max_tokens": max_tokens,
            "thinking_budget": structured.thinking_budget_added,
            "effective_max_tokens": effective_max,
            "thinking_disabled_reason": structured.thinking_disabled_reason(),
            "id_slot": requested_slot,
            "cache_prompt": requested_cache_prompt,
            "json_grammar": settings.llm.json_grammar,
            "response_format_offered": response_format.is_some(),
            "response_format": request.response_format,
            "slots_before": compact_slots_snapshot(slots_before.as_ref()),
        })),
    );

    let start = Instant::now();
    let stream = match client.chat_stream(&request).await {
        Ok(stream) => stream,
        Err(error) => {
            let (report, output_tail) =
                classify_stream_error(&state, &error, requested_slot).await;
            let surfaced = surfaced_stream_error(&report, &error);
            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(
                    Category::Llm,
                    Severity::Safe,
                    "stream_completion",
                    format!("Stream setup error: {}", preview_string(&surfaced, 100)),
                )
                .with_details(json!({
                    "request_id": request_id,
                    "error": error,
                    "kind": report.kind,
                    "llama_output_tail": output_tail,
                })),
            );
            let _ = app.emit(
                "llm-stream-error",
                json!({
                    "requestId": request_id,
                    "error": surfaced,
                }),
            );
            if report.kind != EngineErrorKind::Other {
                emit_engine_error(&app, &report, Some(&request_id), output_tail.as_deref());
            }
            return Err(surfaced);
        }
    };

    tokio::pin!(stream);

    // Register a cancel signal for this request. Inserted only once the stream
    // is live (nothing to cancel before that); removed on EVERY exit path below.
    let mut cancel_rx = {
        let (tx, rx) = tokio::sync::watch::channel(false);
        state
            .cancellations
            .lock()
            .await
            .insert(request_id.clone(), tx);
        rx
    };

    let mut full_content = String::new();
    let mut full_reasoning = String::new();
    let mut token_count: u32 = 0;
    let mut reasoning_token_count: u32 = 0;
    let mut time_to_first_token_ms: Option<u128> = None;
    let mut prompt_tokens_total: u32 = 0;
    let mut prompt_tokens_cached: u32 = 0;
    let mut prompt_tokens_processed: u32 = 0;
    let mut cancelled = false;
    let mut cancel_dead = false;
    let mut stream_error: Option<String> = None;
    let mut last_progress_emit: Option<Instant> = None;

    loop {
        let result = tokio::select! {
            biased;
            changed = cancel_rx.changed(), if !cancel_dead => {
                match changed {
                    Ok(()) => {
                        if *cancel_rx.borrow() {
                            cancelled = true;
                            break;
                        }
                        continue;
                    }
                    // Sender dropped (can't happen while our entry is in the
                    // registry, but never let it truncate a healthy stream).
                    Err(_) => {
                        cancel_dead = true;
                        continue;
                    }
                }
            }
            item = stream.next() => {
                let Some(result) = item else { break; };
                result
            }
        };
        match result {
            Ok(chunk) => {
                // Phases that produce no content token: prompt prefill and
                // (thinking models) reasoning. Both can run for minutes on a
                // cold cache, and without a heartbeat the frontend cannot tell
                // them apart from a wedged server — a 3.5k-token prefill on a
                // 24B model is ~25s of total silence.
                let mut progress_phase: Option<&'static str> = None;

                if let Some(progress) = chunk.prompt_progress.as_ref() {
                    prompt_tokens_total = progress.total;
                    prompt_tokens_cached = progress.cache;
                    prompt_tokens_processed = progress.processed;
                    progress_phase = Some("prefill");
                }

                // Capture reasoning/thinking tokens (not shown to user in real-time)
                if let Some(reasoning) = chunk.reasoning_content() {
                    full_reasoning.push_str(reasoning);
                    reasoning_token_count += 1;
                    progress_phase = Some("reasoning");
                }

                if let Some(phase) = progress_phase {
                    let due = last_progress_emit
                        .map(|t| t.elapsed().as_millis() >= STREAM_PROGRESS_EMIT_INTERVAL_MS)
                        .unwrap_or(true);
                    if due {
                        last_progress_emit = Some(Instant::now());
                        let _ = app.emit(
                            "llm-stream-progress",
                            json!({
                                "requestId": request_id,
                                "phase": phase,
                                "promptTokensTotal": prompt_tokens_total,
                                "promptTokensProcessed": prompt_tokens_processed,
                                "promptTokensCached": prompt_tokens_cached,
                                "reasoningTokenCount": reasoning_token_count,
                                "elapsedMs": start.elapsed().as_millis(),
                            }),
                        );
                    }
                }

                if let Some(content) = chunk.content() {
                    // Record TTFT on first content token (not reasoning)
                    if time_to_first_token_ms.is_none() {
                        time_to_first_token_ms = Some(start.elapsed().as_millis());
                    }

                    full_content.push_str(content);

                    let _ = app.emit(
                        "llm-stream-token",
                        json!({
                            "requestId": request_id,
                            "token": content,
                            "tokenIndex": token_count,
                        }),
                    );

                    token_count += 1;
                }
            }
            Err(e) => {
                let duration_ms = start.elapsed().as_millis();
                let (report, output_tail) =
                    classify_stream_error(&state, &e, requested_slot).await;
                let surfaced = surfaced_stream_error(&report, &e);
                let _ = app.emit_transparency_log(
                    TransparencyLogEntry::new(
                        Category::Llm,
                        Severity::Safe,
                        "stream_completion",
                        format!("Stream error: {}", preview_string(&surfaced, 100)),
                    )
                    .with_details(json!({
                        "request_id": request_id,
                        "error": e,
                        "kind": report.kind,
                        "llama_output_tail": output_tail,
                        "duration_ms": duration_ms,
                        "tokens_before_error": token_count,
                    })),
                );

                let _ = app.emit(
                    "llm-stream-error",
                    json!({
                        "requestId": request_id,
                        "error": surfaced,
                    }),
                );

                if report.kind != EngineErrorKind::Other {
                    emit_engine_error(&app, &report, Some(&request_id), output_tail.as_deref());
                }

                stream_error = Some(surfaced);
                break;
            }
        }
    }

    // Every path out of the loop lands here: release the cancel registry entry.
    state.cancellations.lock().await.remove(&request_id);

    if let Some(e) = stream_error {
        return Err(e);
    }

    if cancelled {
        // Dropping `stream` (on return) closes the connection; llama-server's
        // should_stop check ends the slot's decode task. KV cache is untouched.
        let duration_ms = start.elapsed().as_millis();
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(
                Category::Llm,
                Severity::Safe,
                "stream_completion",
                format!(
                    "Stream cancelled after {} tokens ({:.1}s)",
                    token_count,
                    duration_ms as f64 / 1000.0
                ),
            )
            .with_details(json!({
                "request_id": request_id,
                "cancelled": true,
                "token_count": token_count,
                "duration_ms": duration_ms,
                "response_preview": preview_string(&full_content, 200),
                "id_slot": requested_slot,
            })),
        );

        let _ = app.emit(
            "llm-stream-done",
            json!({
                "requestId": request_id,
                "cancelled": true,
                "fullText": full_content,
                "tokenCount": token_count,
                "reasoningTokenCount": reasoning_token_count,
                "reasoningText": if full_reasoning.is_empty() { None::<String> } else { Some(full_reasoning) },
                "idSlot": requested_slot,
                "cachePrompt": requested_cache_prompt,
                "durationMs": duration_ms,
            }),
        );

        return Ok(());
    }

    let duration_ms = start.elapsed().as_millis();
    let ttft_ms = time_to_first_token_ms.unwrap_or(duration_ms);
    let prompt_tokens_evaluated = prompt_tokens_processed.saturating_sub(prompt_tokens_cached);
    let cache_hit_rate = if prompt_tokens_total > 0 {
        prompt_tokens_cached as f64 / prompt_tokens_total as f64
    } else {
        0.0
    };
    let slots_after = client.get_slots().await.ok();

    // Log completion with cache stats and reasoning info
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "stream_completion",
            format!(
                "Stream complete: {} tokens, {:.1}s (TTFT: {}ms, cache: {}/{} = {:.0}%{})",
                token_count,
                duration_ms as f64 / 1000.0,
                ttft_ms,
                prompt_tokens_cached,
                prompt_tokens_total,
                cache_hit_rate * 100.0,
                if reasoning_token_count > 0 {
                    format!(", thinking: {} tokens", reasoning_token_count)
                } else {
                    String::new()
                }
            ),
        )
        .with_details(json!({
            "request_id": request_id,
            "token_count": token_count,
            "reasoning_token_count": reasoning_token_count,
            "duration_ms": duration_ms,
            "time_to_first_token_ms": ttft_ms,
            "response_preview": preview_string(&full_content, 200),
            "response_length": full_content.len(),
            "reasoning_preview": if full_reasoning.is_empty() { None } else { Some(preview_string(&full_reasoning, 200)) },
            "reasoning_length": full_reasoning.len(),
            "id_slot": requested_slot,
            "cache_prompt": requested_cache_prompt,
            "kv_cache": {
                "prompt_tokens_total": prompt_tokens_total,
                "prompt_tokens_cached": prompt_tokens_cached,
                "prompt_tokens_evaluated": prompt_tokens_evaluated,
                "cache_hit_rate": cache_hit_rate,
            },
            "slots_after": compact_slots_snapshot(slots_after.as_ref()),
        })),
    );

    let _ = app.emit(
        "llm-stream-done",
        json!({
            "requestId": request_id,
            "cancelled": false,
            "fullText": full_content,
            "tokenCount": token_count,
            "reasoningTokenCount": reasoning_token_count,
            "reasoningText": if full_reasoning.is_empty() { None::<String> } else { Some(full_reasoning) },
            "idSlot": requested_slot,
            "cachePrompt": requested_cache_prompt,
            "slotsBefore": compact_slots_snapshot(slots_before.as_ref()),
            "slotsAfter": compact_slots_snapshot(slots_after.as_ref()),
            "durationMs": duration_ms,
            "timeToFirstTokenMs": ttft_ms,
            "kvCache": {
                "promptTokensTotal": prompt_tokens_total,
                "promptTokensCached": prompt_tokens_cached,
                "promptTokensEvaluated": prompt_tokens_evaluated,
                "cacheHitRate": cache_hit_rate,
            },
        }),
    );

    Ok(())
}

/// Query llama-server slot state for KV cache diagnostics.
/// Returns JSON array of slots with cached token counts, prompt info, etc.
#[tauri::command]
pub async fn get_llm_slots(state: State<'_, LlmState>) -> Result<serde_json::Value, String> {
    let client = state.client.lock().await;
    let client = client
        .as_ref()
        .ok_or_else(|| "No model loaded".to_string())?;

    client.get_slots().await
}

/// Check server health
#[tauri::command]
pub async fn check_llm_health(state: State<'_, LlmState>) -> Result<bool, String> {
    let server = state.server.lock().await;

    match &*server {
        Some(s) => {
            let health = s.health_check().await?;
            Ok(health.is_ready())
        }
        None => Ok(false),
    }
}

/// Build info reported to the About popup.
///
/// `running` is parsed from the resolved binary's `--version` output, so it
/// reflects a user-supplied `models/llama-server` self-upgrade. `pinned` is the
/// build the app was bundled against (`src-tauri/LLAMA_VERSION`, compiled in).
#[derive(serde::Serialize)]
pub struct LlamaBuildInfo {
    /// e.g. "1394 (fae3a2807)" — None if the binary is missing or unparseable.
    pub running: Option<String>,
    /// Bundled pin, e.g. "b10173".
    pub pinned: String,
    /// What `SpeculativeDecoding::Auto` resolves to on this backend. Exposed
    /// so Settings can describe the default without re-deriving the rule in
    /// the frontend, where it could drift from the one that actually applies.
    pub speculation_auto_enabled: bool,
}

/// The build the app was compiled against. Stamped at compile time so it never
/// drifts from what `scripts/build-mac.sh` / CI actually downloaded.
const PINNED_LLAMA_VERSION: &str = include_str!("../../LLAMA_VERSION");

/// Pull the build number out of a llama-server `--version` line, as `bN`.
///
/// Newer builds print a semantic version first (`0.4.0-dev`) and the build
/// number inside the parenthesised part, so the first integer on the line is
/// the wrong one to take — scan for the `build ` keyword before falling back to
/// the older `version: N (hash)` spelling.
fn parse_version_build(line: &str) -> Option<String> {
    let rest = line.strip_prefix("version:")?.trim();

    let digits = |s: &str| -> Option<String> {
        let n: String = s.trim_start().chars().take_while(|c| c.is_ascii_digit()).collect();
        (!n.is_empty()).then_some(n)
    };

    // Current: `0.4.0-dev (build 10948, commit 5f436dddb)`
    if let Some((_, after)) = rest.split_once("build ") {
        return digits(after).map(|n| format!("b{n}"));
    }
    // Legacy: `10173 (e9fa0781f)`
    digits(rest).map(|n| format!("b{n}"))
}

/// Report the llama.cpp build for the About popup.
///
/// Runs the resolved binary with `--version` and scrapes the build number out of
/// the line llama-server prints to stderr, normalising it to `bN` so it reads
/// the same as `LLAMA_VERSION`. Two spellings, since `models/llama-server` may
/// be any build a user drops in:
///
/// ```text
/// version: 0.4.0-dev (build 10948, commit 5f436dddb)   // since the semver change
/// version: 10173 (e9fa0781f)                           // older builds
/// ```
///
/// Falls back to `running: None` (UI shows the pinned build) if the binary is
/// absent or no build number can be found.
#[tauri::command]
pub async fn get_llama_build_info() -> LlamaBuildInfo {
    let pinned = PINNED_LLAMA_VERSION.trim().to_string();

    let running = find_llama_server_binary().ok().and_then(|bin| {
        let output = crate::proc::hide_window(std::process::Command::new(&bin).arg("--version"))
            .output()
            .ok()?;
        // The version line goes to stderr, but check both to be safe.
        let combined = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stderr),
            String::from_utf8_lossy(&output.stdout)
        );
        combined.lines().find_map(|line| parse_version_build(line.trim()))
    });

    LlamaBuildInfo {
        running,
        pinned,
        speculation_auto_enabled: crate::fs::SpeculativeDecoding::Auto.enabled(),
    }
}

/// The pinned sidecar inside the source tree, as staged by `build-mac.sh`.
///
/// `src-tauri/binaries/llama-server-<triple>` with its companion
/// `src-tauri/binaries/dylibs-<triple>/`. Found by prefix rather than by
/// reconstructing the target triple, so this needs no change when another
/// platform is added.
pub(crate) fn repo_staged_llama_server(content_root: &std::path::Path) -> Option<PathBuf> {
    let binaries = content_root.join("src-tauri").join("binaries");
    let entry = std::fs::read_dir(&binaries).ok()?.flatten().find(|e| {
        e.file_name()
            .to_str()
            .is_some_and(|n| n.starts_with("llama-server-") && !n.ends_with(".dylib"))
    })?;
    let path = entry.path();
    path.is_file().then_some(path)
}

/// The shared libraries that belong to a resolved llama-server, if they sit in
/// a sibling `dylibs-*` directory rather than beside the binary.
///
/// `build-mac.sh` stages them one level down so the two sets stay together and
/// Tauri can pick them up for signing, which means the binary's own
/// `@loader_path` rpath does not find them. Callers put this on the dynamic
/// loader path when spawning.
pub(crate) fn llama_server_library_dir(binary: &std::path::Path) -> Option<PathBuf> {
    let parent = binary.parent()?;
    let dir = std::fs::read_dir(parent).ok()?.flatten().find(|e| {
        e.file_name().to_str().is_some_and(|n| n.starts_with("dylibs-"))
            && e.path().is_dir()
    })?;
    Some(dir.path())
}

/// Windows dev: the copy of the pinned launcher that sits beside the runtime DLLs.
///
/// `llama-server.exe` is a few-KB launcher; the server is `llama-server-impl.dll`
/// and ggml discovers its `ggml-cpu*`/`ggml-cuda`/`ggml-vulkan` backends by scanning the
/// *executable's* directory (not PATH). The staged sidecar lives in `binaries/`
/// while `build-windows.ps1` puts the DLLs in `binaries/windows-runtime/`, so
/// run from there instead. The copy is refreshed when the staged launcher
/// changes. `None` off Windows, or when no runtime has been staged — macOS and
/// Linux resolution is untouched, and release bundles never reach this (the
/// installer puts the DLLs beside the exe and `is_dev` is false).
pub(crate) fn windows_dev_runtime_exe(staged: &std::path::Path) -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    let dir = staged.parent()?.join("windows-runtime");
    if !has_cpu_backend(&dir) {
        return None;
    }
    let target = dir.join("llama-server.exe");
    let stale = match (std::fs::metadata(staged), std::fs::metadata(&target)) {
        (Ok(s), Ok(t)) => {
            s.len() != t.len()
                || matches!((s.modified(), t.modified()), (Ok(sm), Ok(tm)) if sm > tm)
        }
        (Ok(_), Err(_)) => true,
        _ => return None,
    };
    if stale {
        std::fs::copy(staged, &target).ok()?;
    }
    Some(target)
}

/// Whether `dir` holds a staged ggml CPU backend. ARM64 builds ship one
/// `ggml-cpu.dll`; x64 builds ship only per-microarchitecture variants
/// (`ggml-cpu-x64.dll`, `ggml-cpu-haswell.dll`, …) and no plain one.
fn has_cpu_backend(dir: &std::path::Path) -> bool {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries.flatten().any(|e| {
                let name = e.file_name().to_string_lossy().to_ascii_lowercase();
                name.starts_with("ggml-cpu") && name.ends_with(".dll")
            })
        })
        .unwrap_or(false)
}

/// Find the llama-server binary.
///
/// Search order:
///   1. models/ directory — user override. Put a newer llama-server and its
///      companion shared libraries here to use it without touching the app
///      bundle or waiting for an app update. The ONLY place a user-supplied
///      engine is picked up (USER_GUIDE_ADVANCED.md "Keeping the AI Engine Current").
///   2. **Dev builds only:** the pinned sidecar staged in the source tree —
///      what makes `pnpm tauri dev` test the build the app actually ships.
///   3. Alongside the running executable — the bundled sidecar placed by Tauri
///      in production builds (Contents/MacOS/ on macOS, install dir elsewhere).
///   4. **Dev builds only:** common system paths and PATH (e.g. Homebrew's),
///      so a checkout with nothing staged still runs.
///
/// Release builds never look anywhere else: every release bundles the
/// sidecar, and each extra location is one more place a stray file named
/// `llama-server` gets executed.
///
/// Step 2 exists because steps 3 and 5 both mislead in dev. Tauri stages
/// `llama-server` into `target/debug/` but not the dylibs it links against, so
/// that copy aborts on a dyld error (surfacing as SIGABRT, which the error
/// dialog then blames on memory). Before this step existed, resolution either
/// stopped at that broken copy or — when it was absent — fell all the way
/// through to whatever llama-server was on PATH, in practice Homebrew's: an
/// entirely different build from the pin. Either way a dev session was not
/// testing the shipped engine, which is exactly what the log-format couplings
/// in `measure.rs` and `server.rs` are most sensitive to. The workaround was to
/// hand-copy a binary into `models/`, which shadowed the pin from step 1 and
/// went stale on the next `LLAMA_VERSION` bump.
pub(crate) fn find_llama_server_binary() -> Result<PathBuf, String> {
    let binary_name = if cfg!(windows) {
        "llama-server.exe"
    } else {
        "llama-server"
    };

    let paths = get_paths();

    // Check models/ first — intentional user override takes priority over the
    // bundled sidecar. Users who need a newer llama.cpp build for a new model
    // put the server and its companion shared libraries here.
    let in_models = paths.models.join(binary_name);
    if in_models.exists() {
        log::info!("Using user-provided llama-server from models/: {}", in_models.display());
        return Ok(in_models);
    }

    // In a dev build, the source-tree sidecar outranks the copy sitting next to
    // the executable. Tauri stages `llama-server` into `target/debug/` but not
    // the dylibs it links against, so that copy aborts on a dyld error the
    // moment it is spawned — and it is *always* present, so without this it
    // wins every time and the pinned binary one directory over is never
    // reached. Gated on `is_dev` so a release bundle, where the adjacent
    // sidecar is the correct answer and resolves through its Frameworks rpath,
    // is untouched.
    if paths.is_dev {
        if let Some(staged) = repo_staged_llama_server(&paths.content_root) {
            let staged = windows_dev_runtime_exe(&staged).unwrap_or(staged);
            log::info!("Using pinned llama-server from the source tree: {}", staged.display());
            return Ok(staged);
        }
    }

    // Check alongside the running executable — the bundled production sidecar.
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let bundled = exe_dir.join(binary_name);
            if bundled.exists() {
                log::debug!("Using bundled llama-server at {}", bundled.display());
                return Ok(bundled);
            }
        }
    }

    if !paths.is_dev {
        return Err(format!(
            "llama-server not found. It should be bundled with the app; reinstall it, \
             or put a llama-server and its library files in {}.",
            paths.models.display()
        ));
    }

    // Dev only from here: common system paths
    let system_paths = [
        "/usr/local/bin/llama-server",
        "/usr/bin/llama-server",
        "/opt/homebrew/bin/llama-server",
    ];

    for path in system_paths {
        let p = PathBuf::from(path);
        if p.exists() {
            return Ok(p);
        }
    }

    // Check PATH
    let which_cmd = if cfg!(windows) { "where" } else { "which" };
    if let Ok(output) =
        crate::proc::hide_window(std::process::Command::new(which_cmd).arg("llama-server")).output()
    {
        if output.status.success() {
            let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !path.is_empty() {
                return Ok(PathBuf::from(path));
            }
        }
    }

    Err("llama-server binary not found. Place it alongside the app binary or in the models/ directory.".to_string())
}

/// Load VLM model with mmproj for media analysis.
///
/// The pair comes from `vlm_select::effective_vlm_pair`: the one pinned in
/// `models.yml`, else the best installed one, usually the player's own chat
/// model with its image reader. Starts llama-server with vision capabilities
/// (single slot), stopping any existing server first.
#[tauri::command]
pub async fn load_vlm_for_analysis(
    app: AppHandle,
    state: State<'_, LlmState>,
) -> Result<LoadModelResponse, String> {
    let pair = crate::analysis::vlm_select::effective_vlm_pair();
    let name = pair
        .as_ref()
        .map(|pair| pair.model.clone())
        .unwrap_or_else(|| crate::fs::resolve_models().vlm.model_path);
    with_background_model_load(&app, &state, &name, load_vlm_internal(&app, &state, pair)).await
}

async fn load_vlm_internal(
    app: &AppHandle,
    state: &LlmState,
    pair: Option<crate::analysis::vlm_select::VlmPair>,
) -> Result<LoadModelResponse, String> {
    let reg = crate::fs::resolve_models();
    let Some(pair) = pair else {
        return Ok(LoadModelResponse {
            success: false,
            port: None,
            model_name: None,
            error: Some(format!(
                "MODEL_MISSING:vlm:VLM model not found: {} with {}",
                reg.vlm.model_path, reg.vlm.mmproj_path
            )),
        });
    };
    // Visible, not silent: descriptions differ between models (2026-10-04: a
    // stale Qwen3-VL pair quietly replaced a missing Gemma file and looped on
    // 9 of 17 images).
    let pin_missing = !pair.pinned && crate::fs::get_models_config().vlm_overridden();
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Media,
            if pin_missing { Severity::Warning } else { Severity::Safe },
            "load_vlm_for_analysis",
            if pin_missing {
                format!(
                    "Image analysis model {} is not installed — using {} instead",
                    reg.vlm.model_path, pair.model
                )
            } else if pair.pinned {
                format!("Image analysis uses {} (set in models.yml)", pair.model)
            } else {
                format!("Image analysis uses {} (best installed model)", pair.model)
            },
        )
        .with_details(json!({
            "model": pair.model_path.display().to_string(),
            "mmproj": pair.mmproj_path.display().to_string(),
            "pinned": pair.pinned,
        })),
    );
    let crate::analysis::vlm_select::VlmPair { model_path, mmproj_path, .. } = pair;

    state.loads.model_name(load_display_name(&model_path.to_string_lossy()));
    if let Some(progress) = state.loads.snapshot() { emit_load_progress(app, &progress); }
    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::Media,
        Severity::Safe,
        "load_vlm_for_analysis",
        format!(
            "Loading VLM for analysis: {}",
            model_path.file_name().unwrap_or_default().to_string_lossy()
        ),
    ));

    // Stop any existing server
    {
        let mut server = state.server.lock().await;
        if let Some(s) = server.take() {
            let _ = s.stop().await;
        }
    }
    {
        let mut client = state.client.lock().await;
        *client = None;
    }

    let binary_path = find_llama_server_binary()?;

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
        // Picture detail per image (models.yml `vlm.image_tokens`, default
        // 560 — what the prompt was tuned at).
        image_tokens: reg.vlm.image_tokens,
        // llama-server disables speculation under multimodal anyway; being
        // explicit keeps the VLM window a single-purpose, minimal config.
        draft: None,
        fit_target_mib: crate::llm::hardware::simulated_fit_target_mib(),
    };

    let llama_server = LlamaServer::new(config);

    match llama_server.start_with_progress(&|phase| load_phase(app, state, phase)).await {
        Ok(()) => {
            let port = llama_server.get_port().await;
            let model_name = model_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string());

            {
                let mut server = state.server.lock().await;
                *server = Some(llama_server);
            }

            if let Some(p) = port {
                let mut client = state.client.lock().await;
                *client = Some(LlamaClient::new(p));
            }

            let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                Category::Media,
                Severity::Safe,
                "load_vlm_for_analysis",
                format!("VLM ready on port {:?}", port),
            ));

            Ok(LoadModelResponse {
                success: true,
                port,
                model_name,
                error: None,
            })
        }
        Err(e) => {
            let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                Category::Media,
                Severity::Safe,
                "load_vlm_for_analysis",
                format!("VLM load failed: {}", preview_string(&e, 100)),
            ));

            Ok(LoadModelResponse {
                success: false,
                port: None,
                model_name: None,
                error: Some(e),
            })
        }
    }
}

/// Stop the VLM server and load the text LLM from settings.
///
/// Delegates to `load_model_internal()` which already stops any running server.
/// Falls back gracefully if no text model is configured.
#[tauri::command]
pub async fn swap_to_text_llm(
    app: AppHandle,
    state: State<'_, LlmState>,
) -> Result<LoadModelResponse, String> {
    let settings = crate::fs::get_settings();

    let model_path = match &settings.llm.model_path {
        Some(p) => p.clone(),
        None => {
            // No text model configured — just stop the VLM server
            {
                let mut server = state.server.lock().await;
                if let Some(s) = server.take() {
                    let _ = s.stop().await;
                }
            }
            {
                let mut client = state.client.lock().await;
                *client = None;
            }

            let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                Category::Media,
                Severity::Safe,
                "swap_to_text_llm",
                "No text model configured, VLM stopped".to_string(),
            ));

            return Ok(LoadModelResponse {
                success: false,
                port: None,
                model_name: None,
                error: Some("No text model configured in settings.llm.model_path".to_string()),
            });
        }
    };

    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::Media,
        Severity::Safe,
        "swap_to_text_llm",
        format!("Swapping VLM → text LLM: {}", model_path),
    ));

    // Reuse the original text LLM port to prevent port mismatch during swap
    let preferred_port = {
        let port = state.text_port.lock().await;
        *port
    };

    // Restore the slot plan from before the VLM swap (per-character dialogue
    // slots must survive analysis round-trips mid story load).
    let n_parallel = {
        let n = state.text_n_parallel.lock().await;
        *n
    };

    let request = LoadModelRequest {
        model_path,
        binary_path: None,
        n_gpu_layers: None,
        ctx_size: None,
        preferred_port,
        n_parallel,
        presentation: LoadPresentation::Dialog,
    };

    let result = load_model_internal(&app, &state, request).await;

    if let Ok(ref response) = result {
        let _ = app.emit_transparency_log(TransparencyLogEntry::new(
            Category::Media,
            Severity::Safe,
            "swap_to_text_llm",
            if response.success {
                format!("Text LLM ready on port {:?}", response.port)
            } else {
                format!("Text LLM load failed: {:?}", response.error)
            },
        ));
    }

    result
}

/// Relaunch the text engine with a different (smaller) model after a
/// classified engine failure — the narrow, sanctioned mid-story relaunch
/// carve-out (AGENTS.md §4):
/// the slot TOPOLOGY is preserved exactly (same n_parallel, same per-slot
/// ctx, same port when possible), only the model changes. The frontend then
/// resumes from its autosave, so dialogue context rebuilds from text.
#[tauri::command]
pub async fn recover_engine_with_model(
    app: AppHandle,
    state: State<'_, LlmState>,
    model_path: String,
) -> Result<LoadModelResponse, String> {
    // Refuse during a VLM analysis window — the normal swap-back path owns
    // that transition (recovery would clobber its port/slot bookkeeping).
    let (old_model, live_n_parallel, live_per_slot_ctx) = {
        let server = state.server.lock().await;
        match server.as_ref() {
            Some(s) => {
                let config = s.config();
                if config.mmproj_path.is_some() {
                    return Err(
                        "Cannot recover while the analysis (VLM) engine is loaded — \
                         finish or cancel analysis first"
                            .to_string(),
                    );
                }
                (
                    config
                        .model_path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string()),
                    Some(config.n_parallel),
                    Some(config.ctx_size / config.n_parallel.max(1)),
                )
            }
            None => (None, None, None),
        }
    };

    // Unchanged topology: live server config wins; a truly dead engine falls
    // back to the last text-launch plan + settings.
    let n_parallel = match live_n_parallel {
        Some(n) => Some(n),
        None => *state.text_n_parallel.lock().await,
    };
    let preferred_port = *state.text_port.lock().await;

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Info,
            "engine_recovery",
            format!(
                "Engine recovery: switching {} → {} (topology unchanged: {:?} slots)",
                old_model.as_deref().unwrap_or("(no engine)"),
                model_path,
                n_parallel,
            ),
        )
        .with_details(json!({
            "old_model": old_model,
            "new_model": model_path,
            "n_parallel": n_parallel,
            "per_slot_ctx": live_per_slot_ctx,
            "preferred_port": preferred_port,
        })),
    );

    let request = LoadModelRequest {
        model_path,
        binary_path: None,
        n_gpu_layers: None,
        ctx_size: live_per_slot_ctx,
        preferred_port,
        n_parallel,
        presentation: LoadPresentation::Dialog,
    };
    load_model_internal(&app, &state, request).await
}

// ============================================================================
// Per-character dialogue slots
// ============================================================================

/// The dialogue slot plan for a story session.
#[derive(Debug, Clone, serde::Serialize)]
pub struct SlotPlan {
    /// First dialogue slot (always 3; slots 0-2 are infrastructure).
    pub dialogue_slot_base: u32,
    /// Number of dedicated character slots available to this story.
    pub dialogue_slot_count: u32,
    /// Total slots the server is running with.
    pub n_parallel: u32,
    /// Whether the server was relaunched to satisfy this plan.
    pub relaunched: bool,
    /// The settings cap (so the UI can explain overflow sharing).
    pub max_character_slots: u32,
}

/// Size the dialogue slot pool for a story. Called ONCE from the story-load
/// path, before any dialogue generation — NEVER mid-game (a relaunch is a
/// full model reload, acceptable only behind the story loading screen).
///
/// Each story character gets a dedicated slot (3, 4, 5, ...) so their system
/// prompt stays KV-cached across the session — switching speakers never
/// reprocesses a prompt. Stories with more characters than the settings cap
/// share the last slot for the overflow.
#[tauri::command]
pub async fn ensure_dialogue_slots(
    app: AppHandle,
    state: State<'_, LlmState>,
    num_characters: u32,
) -> Result<SlotPlan, String> {
    let settings = crate::fs::get_settings();
    let cap = settings.llm.max_character_slots.max(1);
    let char_slots = num_characters.clamp(1, cap);
    let needed = DIALOGUE_SLOT_BASE + char_slots;

    // Inspect the live server: is it the text LLM, and does it already have
    // enough slots? (mmproj set means a VLM is loaded — always replace it.)
    let live = {
        let server = state.server.lock().await;
        match server.as_ref() {
            Some(s) => {
                let cfg = s.config();
                Some((
                    cfg.n_parallel,
                    cfg.mmproj_path.is_none(),
                    cfg.ctx_size / cfg.n_parallel.max(1),
                    cfg.n_gpu_layers,
                ))
            }
            None => None,
        }
    };

    if let Some((n_parallel, is_text, _, _)) = live {
        if is_text && n_parallel >= needed {
            let plan = SlotPlan {
                dialogue_slot_base: DIALOGUE_SLOT_BASE,
                dialogue_slot_count: char_slots,
                n_parallel,
                relaunched: false,
                max_character_slots: cap,
            };
            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(
                    Category::Llm,
                    Severity::Safe,
                    "ensure_dialogue_slots",
                    format!(
                        "Slot plan: {} character slot(s) at {}..{} (server already has {} slots)",
                        char_slots,
                        DIALOGUE_SLOT_BASE,
                        DIALOGUE_SLOT_BASE + char_slots - 1,
                        n_parallel
                    ),
                )
                .with_details(json!({
                    "num_characters": num_characters,
                    "max_character_slots": cap,
                    "plan": serde_json::to_value(&plan).unwrap_or(Value::Null),
                })),
            );
            return Ok(plan);
        }
    }

    // Relaunch the text LLM with a bigger pool. Reuse the live text server's
    // per-slot ctx and GPU layers when available so a request-time override
    // survives the relaunch.
    let model_path = settings
        .llm
        .model_path
        .clone()
        .ok_or("No text model configured (settings.llm.model_path)")?;
    let preferred_port = {
        let port = state.text_port.lock().await;
        *port
    };
    let (ctx_size, n_gpu_layers) = match live {
        Some((_, true, per_slot_ctx, gpu)) => (Some(per_slot_ctx), gpu),
        _ => (None, None),
    };

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Info,
            "ensure_dialogue_slots",
            format!(
                "Relaunching llama-server with {} slots for {} character(s) (story load)",
                needed, char_slots
            ),
        )
        .with_details(json!({
            "num_characters": num_characters,
            "max_character_slots": cap,
            "n_parallel": needed,
        })),
    );

    let request = LoadModelRequest {
        model_path,
        binary_path: None,
        n_gpu_layers,
        ctx_size,
        preferred_port,
        n_parallel: Some(needed),
        presentation: LoadPresentation::Dialog,
    };
    let response = load_model_internal(&app, &state, request).await?;
    if !response.success {
        return Err(response
            .error
            .unwrap_or_else(|| "Failed to relaunch llama-server for dialogue slots".to_string()));
    }

    Ok(SlotPlan {
        dialogue_slot_base: DIALOGUE_SLOT_BASE,
        dialogue_slot_count: char_slots,
        n_parallel: needed,
        relaunched: true,
        max_character_slots: cap,
    })
}

/// A model the launcher may load before the player presses Play.
#[derive(Debug, Clone, serde::Serialize)]
pub struct EnginePreloadTarget {
    /// As stored in the story's remembered choice (relative to `models/`).
    pub model_path: String,
    /// Slots this story needs: 3 infrastructure + its cast, up to the cap.
    pub n_parallel: u32,
}

/// The text engine as it is running now, for [`preload_is_useful`].
struct LiveEngine<'a> {
    model_path: &'a Path,
    n_parallel: u32,
    /// A vision model is loaded: image analysis owns the engine.
    is_vision: bool,
}

/// Would loading `target` with `needed` slots change anything, and is the
/// engine free to be replaced? False when image analysis holds the engine, or
/// when the running engine already serves this story.
fn preload_is_useful(live: Option<LiveEngine<'_>>, target: &Path, needed: u32) -> bool {
    match live {
        None => true,
        Some(engine) if engine.is_vision => false,
        Some(engine) => !(engine.model_path == target && engine.n_parallel >= needed),
    }
}

/// Which model, if any, the launcher should start loading when the player
/// opens a story, before Play is pressed.
///
/// Only a load the Play button would make without asking, on a model that has
/// already worked here: the story has a remembered model choice ("Don't ask
/// again for this story", or the one recorded after its first proven run),
/// the file is still there, and run history has a successful load of it at
/// this story's slot count or heavier. Anything else returns `None` and the
/// load waits for the click, where the usual checks and dialogs run.
///
/// Also `None` when there is nothing to gain or the engine is not free: a
/// load is already in flight, image analysis has a vision model loaded, or
/// the running engine already has this model with enough slots.
#[tauri::command]
pub async fn story_engine_preload_target(
    state: State<'_, LlmState>,
    story_id: String,
    num_characters: u32,
) -> Result<Option<EnginePreloadTarget>, String> {
    crate::fs::validate_path_component("story", &story_id)?;
    let settings = crate::fs::get_settings();
    let Some(pref) = settings.llm.story_model_prefs.get(&story_id) else {
        return Ok(None);
    };
    let full_path = resolve_model_path(&pref.model_path);
    let Ok(metadata) = std::fs::metadata(&full_path) else {
        return Ok(None);
    };

    let cap = settings.llm.max_character_slots.max(1);
    let needed = DIALOGUE_SLOT_BASE + num_characters.clamp(1, cap);

    let filename = full_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| pref.model_path.clone());
    let backend = crate::llm::hardware::memory_budget().history_backend();
    let verdict = crate::llm::history::selection_verdict_for(
        &filename,
        metadata.len(),
        &backend,
        needed,
        settings.llm.context_size,
    );
    if !matches!(verdict, crate::llm::history::HistoryVerdict::Proven { .. }) {
        return Ok(None);
    }

    if state.loads.snapshot().is_some() {
        return Ok(None);
    }
    let useful = {
        let server = state.server.lock().await;
        let live = server.as_ref().map(|s| {
            let cfg = s.config();
            LiveEngine {
                model_path: cfg.model_path.as_path(),
                n_parallel: cfg.n_parallel,
                is_vision: cfg.mmproj_path.is_some(),
            }
        });
        preload_is_useful(live, &full_path, needed)
    };
    if !useful {
        return Ok(None);
    }

    Ok(Some(EnginePreloadTarget {
        model_path: pref.model_path.clone(),
        n_parallel: needed,
    }))
}

/// Prefill a dialogue slot's KV cache with a character's system prompt so the
/// first real generation skips the system-prompt prefill. Mirrors
/// warm_compaction_slot. Failure is non-fatal — the frontend fires these in
/// parallel at story load and ignores errors.
#[tauri::command]
pub async fn warm_dialogue_slot(
    app: AppHandle,
    state: State<'_, LlmState>,
    id_slot: i32,
    system_prompt: String,
) -> Result<(), String> {
    validate_slot(&state, Some(id_slot)).await?;

    let client = {
        let guard = state.client.lock().await;
        guard
            .as_ref()
            .ok_or_else(|| "No model loaded".to_string())?
            .clone()
    };

    let messages = vec![
        ChatMessage::system(system_prompt.clone()),
        ChatMessage::user(".".to_string()),
    ];
    let mut request = ChatCompletionRequest::new(messages);
    request.id_slot = Some(id_slot);
    request.cache_prompt = Some(true);
    request = request.with_max_tokens(1).with_temperature(0.0);

    let start = Instant::now();
    let result = client.chat(&request).await;
    let duration_ms = start.elapsed().as_millis();

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "warm_dialogue_slot",
            format!(
                "Warmed slot {} ({} chars, {:.1}s){}",
                id_slot,
                system_prompt.len(),
                duration_ms as f64 / 1000.0,
                if result.is_err() { " — FAILED" } else { "" }
            ),
        )
        .with_details(json!({
            "id_slot": id_slot,
            "system_prompt_length": system_prompt.len(),
            "duration_ms": duration_ms,
            "error": result.as_ref().err(),
        })),
    );

    result.map(|_| ())
}

/// VRAM cost estimate for one dialogue slot, shown next to the
/// "Max character slots" setting. Ballpark only: assumes f16 KV cache.
#[derive(Debug, Clone, serde::Serialize)]
pub struct CharacterSlotVramEstimate {
    pub per_slot_ctx: u32,
    /// KV bytes per token across full-attention layers only. `None` when the
    /// model header could not be read.
    pub kv_bytes_per_token: Option<u64>,
    pub bytes_per_slot: Option<u64>,
    pub architecture: Option<String>,
    /// "gguf" when read from the model header, "unavailable" otherwise.
    pub source: String,
}

/// How close the configured context is to what prompts actually need.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ContextPressure {
    pub per_slot_ctx: u32,
    /// Largest prompt any slot has processed this session, in tokens.
    pub peak_prompt_tokens: u32,
    /// Per-slot peaks, largest first. Slots 3+ are one character each.
    pub slots: Vec<crate::llm::measure::SlotPromptPeak>,
    /// True once prompts are close enough to the ceiling that a longer scene
    /// could be refused.
    pub crowded: bool,
}

/// Share of the context above which a scene is at real risk of being cut off.
///
/// A prompt does not have to reach the limit to break a story: the reply still
/// has to fit alongside it, and the transcript only grows.
const CONTEXT_CROWDED_FRACTION: f32 = 0.75;

/// Report what prompts have actually cost against the configured context.
///
/// Character personas, boundaries, voice examples and the running transcript
/// all land in the same window, so the right context size is a property of the
/// cast, not a number to guess at. Raising it is not free either — KV cache
/// scales linearly with context across every slot — so the trade needs real
/// figures on both sides.
#[tauri::command]
pub async fn get_context_pressure(state: State<'_, LlmState>) -> Result<ContextPressure, String> {
    let per_slot_ctx = crate::fs::get_settings().llm.context_size;
    let slots = {
        let server = state.server.lock().await;
        server
            .as_ref()
            .map(|s| s.prompt_peaks())
            .unwrap_or_default()
    };
    let peak_prompt_tokens = slots.first().map(|p| p.prompt_tokens).unwrap_or(0);
    Ok(ContextPressure {
        per_slot_ctx,
        peak_prompt_tokens,
        crowded: peak_prompt_tokens as f32 > per_slot_ctx as f32 * CONTEXT_CROWDED_FRACTION,
        slots,
    })
}

/// The local record of what models have done on this machine.
#[tauri::command]
pub fn get_engine_history() -> Vec<crate::llm::history::EngineRun> {
    crate::llm::history::load_runs()
}

/// Forget every recorded measurement. Fit verdicts fall back to estimates.
#[tauri::command]
pub fn clear_engine_history(app: AppHandle) -> Result<(), String> {
    crate::llm::history::clear_runs();
    let _ = app.emit_transparency_log(TransparencyLogEntry::new(
        Category::Llm,
        Severity::Safe,
        "engine_history",
        "Cleared local engine measurements".to_string(),
    ));
    Ok(())
}

/// Write the measurement history somewhere the user chose.
///
/// Export is deliberately manual and file-based: nothing is transmitted, and
/// sharing a copy is an act the player performs, not something the app does
/// on their behalf.
#[tauri::command]
pub fn export_engine_history(app: AppHandle, destination: String) -> Result<String, String> {
    let runs = crate::llm::history::load_runs();
    if runs.is_empty() {
        return Err("No measurements recorded yet".to_string());
    }
    let path = PathBuf::from(&destination);
    let text = serde_json::to_string_pretty(&runs)
        .map_err(|e| format!("Could not serialize measurements: {e}"))?;
    std::fs::write(&path, text).map_err(|e| format!("Could not write {destination}: {e}"))?;

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Llm,
            Severity::Safe,
            "engine_history",
            format!("Exported {} engine measurements", runs.len()),
        )
        .with_details(json!({ "destination": destination, "runs": runs.len() })),
    );
    Ok(path.display().to_string())
}

#[tauri::command]
pub fn estimate_character_slot_vram() -> CharacterSlotVramEstimate {
    let settings = crate::fs::get_settings();
    let per_slot_ctx = settings.llm.context_size;

    let unavailable = CharacterSlotVramEstimate {
        per_slot_ctx,
        kv_bytes_per_token: None,
        bytes_per_slot: None,
        architecture: None,
        source: "unavailable".to_string(),
    };

    let Some(model_rel) = settings.llm.model_path else {
        return unavailable;
    };
    let model_path = if PathBuf::from(&model_rel).is_absolute() {
        PathBuf::from(&model_rel)
    } else {
        get_paths().models.join(&model_rel)
    };

    match crate::llm::gguf::read_kv_geometry(&model_path) {
        Ok(geo) => CharacterSlotVramEstimate {
            per_slot_ctx,
            kv_bytes_per_token: Some(geo.full_bytes_per_token),
            // Interleaved-attention models cap most layers at their sliding
            // window, so this is NOT bytes-per-token × context — see
            // GgufKvGeometry::kv_cache_bytes.
            bytes_per_slot: Some(geo.kv_cache_bytes(per_slot_ctx, LLAMA_BATCH_SIZE)),
            architecture: Some(geo.architecture),
            source: "gguf".to_string(),
        },
        Err(_) => unavailable,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        has_cpu_backend, llama_server_library_dir, parse_version_build,
        repo_staged_llama_server, resolve_gpu_layers, windows_dev_runtime_exe,
    };

    /// Loading a story's model ahead of Play must never take the engine from
    /// image analysis, and must not relaunch an engine that already serves
    /// the story.
    #[test]
    fn preload_only_when_it_changes_something_and_the_engine_is_free() {
        use super::{preload_is_useful, LiveEngine};
        use std::path::Path;

        let target = Path::new("/models/story-model.gguf");
        let live = |model: &'static str, n_parallel: u32, is_vision: bool| {
            Some(LiveEngine { model_path: Path::new(model), n_parallel, is_vision })
        };

        // Nothing loaded: load it.
        assert!(preload_is_useful(None, target, 5));
        // Same model, enough slots (exactly, or more): nothing to do.
        assert!(!preload_is_useful(live("/models/story-model.gguf", 5, false), target, 5));
        assert!(!preload_is_useful(live("/models/story-model.gguf", 7, false), target, 5));
        // Same model, too few slots: relaunching now saves a relaunch at Play.
        assert!(preload_is_useful(live("/models/story-model.gguf", 4, false), target, 5));
        // Another text model: replace it.
        assert!(preload_is_useful(live("/models/other.gguf", 7, false), target, 5));
        // A vision model is loaded: image analysis is using the engine.
        assert!(!preload_is_useful(live("/models/vision.gguf", 1, true), target, 5));
        assert!(!preload_is_useful(live("/models/story-model.gguf", 7, true), target, 5));
    }

    #[test]
    fn load_labels_hide_quantization_and_keep_model_size() {
        assert_eq!(super::load_display_name("/models/gemma-4-26B-A4B-it-UD-Q4_K_XL.gguf"), "gemma 4 26B A4B");
        assert_eq!(super::load_display_name("Qwen3-VL-4B-Instruct-IQ3_XXS.gguf"), "Qwen3 VL 4B");
        assert_eq!(super::load_display_name("model-100B-BF16.gguf"), "model 100B");
        assert_eq!(super::load_display_name("Example-100B.GGUF"), "Example 100B");
    }

    #[test]
    fn gpu_layer_override_wins_over_settings() {
        assert_eq!(resolve_gpu_layers(Some(12), 0), Some(12));
    }

    // ── Which llama.cpp a dev run actually gets ──────────────────────────

    /// llama.cpp moved to semantic versioning, so the first integer on the
    /// `--version` line stopped being the build number. Reading it positionally
    /// yields "b0" from `0.4.0-dev`, which matches no pin and so reports every
    /// binary as a mismatched override.
    #[test]
    fn the_build_number_survives_semantic_versioning() {
        assert_eq!(
            parse_version_build("version: 0.4.0-dev (build 10948, commit 5f436dddb)").as_deref(),
            Some("b10948")
        );
        assert_eq!(
            parse_version_build("version: 10173 (e9fa0781f)").as_deref(),
            Some("b10173")
        );
        assert_eq!(parse_version_build("built with AppleClang 21.0.0"), None);
    }

    /// The source-tree sidecar is found by prefix, and its libraries are in a
    /// sibling directory rather than beside it — the reason `start` has to set
    /// a library-path variable at all.
    #[test]
    fn the_staged_sidecar_is_found_with_its_libraries() {
        let tmp = std::env::temp_dir().join(format!(
            "as-sidecar-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let binaries = tmp.join("src-tauri").join("binaries");
        std::fs::create_dir_all(binaries.join("dylibs-aarch64-apple-darwin")).unwrap();

        // Nothing staged yet: dev would fall through to PATH.
        assert_eq!(repo_staged_llama_server(&tmp), None);

        let binary = binaries.join("llama-server-aarch64-apple-darwin");
        std::fs::write(&binary, b"#!/bin/sh\n").unwrap();

        let found = repo_staged_llama_server(&tmp).expect("staged sidecar is found");
        assert_eq!(found, binary);
        assert_eq!(
            llama_server_library_dir(&found),
            Some(binaries.join("dylibs-aarch64-apple-darwin"))
        );

        // A user override in models/ keeps its libraries beside the binary, so
        // there is no sibling dylibs- directory and no variable to set.
        let models = tmp.join("models");
        std::fs::create_dir_all(&models).unwrap();
        let override_binary = models.join("llama-server");
        std::fs::write(&override_binary, b"#!/bin/sh\n").unwrap();
        assert_eq!(llama_server_library_dir(&override_binary), None);

        std::fs::remove_dir_all(&tmp).ok();
    }

    /// Windows dev runs the launcher copy beside the staged DLLs. x64 llama.cpp
    /// ships only per-CPU `ggml-cpu-<arch>.dll` variants (no plain
    /// `ggml-cpu.dll`, which only ARM64 has); requiring the plain name sent
    /// every x64 dev run to the bare sidecar, which then found no backend.
    #[test]
    fn windows_dev_runtime_is_found_with_x64_and_arm64_cpu_backends() {
        let tmp = std::env::temp_dir().join(format!(
            "as-winrt-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let binaries = tmp.join("binaries");
        let runtime = binaries.join("windows-runtime");
        std::fs::create_dir_all(&runtime).unwrap();
        let staged = binaries.join("llama-server-x86_64-pc-windows-msvc.exe");
        std::fs::write(&staged, b"launcher").unwrap();

        // No CPU backend staged: nothing to run from.
        assert!(!has_cpu_backend(&runtime));
        assert_eq!(windows_dev_runtime_exe(&staged), None);

        // x64 layout: variants only.
        std::fs::write(runtime.join("ggml-cpu-haswell.dll"), b"").unwrap();
        assert!(has_cpu_backend(&runtime));
        if cfg!(windows) {
            assert_eq!(windows_dev_runtime_exe(&staged), Some(runtime.join("llama-server.exe")));
            assert!(runtime.join("llama-server.exe").is_file());
        }

        // ARM64 layout: the plain name.
        std::fs::remove_file(runtime.join("ggml-cpu-haswell.dll")).unwrap();
        std::fs::write(runtime.join("ggml-cpu.dll"), b"").unwrap();
        assert!(has_cpu_backend(&runtime));

        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn gpu_layer_setting_distinguishes_auto_and_cpu_only() {
        assert_eq!(resolve_gpu_layers(None, -1), None);
        assert_eq!(resolve_gpu_layers(None, 0), Some(0));
        assert_eq!(resolve_gpu_layers(None, 24), Some(24));
        assert_eq!(resolve_gpu_layers(None, -2), None);
    }

    // A crash is reported when llama-server died on its own, and only then.
    // The servers below hold real short-lived processes; none is ever
    // stopped through `LlamaServer::stop`, which would delete a running
    // app's PID file.

    /// What a request sees when nothing listens on the engine's port.
    #[cfg(unix)]
    const REFUSED: &str = "Request failed: error sending request for url \
                           (http://127.0.0.1:8080/v1/chat/completions): connection refused";

    #[cfg(unix)]
    async fn server_running(script: &str) -> super::LlamaServer {
        let server = super::LlamaServer::new(super::ServerConfig::default());
        let child = tokio::process::Command::new("sh")
            .args(["-c", script])
            .kill_on_drop(true)
            .spawn()
            .expect("sh is available on every Unix");
        server.adopt_for_test(child).await;
        server
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_request_that_fails_because_the_engine_died_is_a_crash() {
        use super::{classify_stream_error, EngineErrorContext, EngineErrorKind, LlmState};
        use crate::llm::engine_error::SuggestedAction;

        let state = LlmState::default();
        // Not waited for: the request fails while the exit is still on its
        // way, as it does after a real kill.
        *state.server.lock().await = Some(server_running("exit 1").await);

        let (report, _) = classify_stream_error(&state, REFUSED, Some(3)).await;
        assert_eq!(report.kind, EngineErrorKind::Crashed);
        assert_eq!(report.context, EngineErrorContext::Dialogue);
        assert_eq!(report.suggested_action, SuggestedAction::Retry);

        // A helper call finds the same fact; its caller decides not to
        // raise a dialog.
        let (report, _) = classify_stream_error(&state, REFUSED, Some(1)).await;
        assert_eq!(report.kind, EngineErrorKind::Crashed);
        assert_eq!(report.context, EngineErrorContext::Helper);
    }

    /// Story switch, recovery, VLM swap, unload and app exit all take the
    /// server out of the state before stopping it, so a request they cut off
    /// finds nothing there, or the engine that replaced it.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_request_cut_off_by_a_deliberate_stop_is_not_a_crash() {
        use super::{classify_stream_error, EngineErrorKind, LlmState};

        let state = LlmState::default();
        let (report, _) = classify_stream_error(&state, REFUSED, Some(3)).await;
        assert_eq!(report.kind, EngineErrorKind::Other, "no engine in the state");

        *state.server.lock().await = Some(server_running("sleep 30").await);
        let (report, _) = classify_stream_error(&state, REFUSED, Some(3)).await;
        assert_eq!(report.kind, EngineErrorKind::Other, "the replacement engine is alive");

        // Even a stopped server left in the state does not read as a crash.
        let stopped = server_running("sleep 30").await;
        stopped.abort().await.unwrap();
        *state.server.lock().await = Some(stopped);
        let (report, _) = classify_stream_error(&state, REFUSED, Some(3)).await;
        assert_eq!(report.kind, EngineErrorKind::Other, "the app stopped this one");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_warmup_probe_that_loses_the_engine_is_a_crash_not_a_compute_error() {
        use super::{classify_warmup_failure, EngineErrorKind};

        let died = server_running("exit 1").await;
        let (kind, _) = classify_warmup_failure(&died, REFUSED).await;
        assert_eq!(kind, EngineErrorKind::Crashed);

        // The older rule still holds for an engine that is running and
        // cannot answer.
        let alive = server_running("sleep 30").await;
        let (kind, _) = classify_warmup_failure(&alive, "Chat completion failed (500): ???").await;
        assert_eq!(kind, EngineErrorKind::ComputeError);
    }
}
