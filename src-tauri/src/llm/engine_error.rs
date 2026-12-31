//! Classification of llama-server failures into actionable engine errors.
//!
//! Single source of truth for the stderr/HTTP fingerprints that mean
//! "out of memory", "context overflow", etc. Three consumers classify
//! through here so a Metal OOM looks the same everywhere:
//! startup exit (`server::humanize_llama_exit`), the load/warmup path,
//! and the streaming/completion paths (`llm_commands`).
//!
//! A crash is the one diagnosis the text cannot give: llama-server dying
//! leaves "connection refused", which says nothing. Whether the process
//! exited on its own is a fact the server keeps
//! (`LlamaServer::unexpected_exit`), and [`classify_failure`] takes it as an
//! argument.
//!
//! The observed Metal failure mode this exists for: llama-server OOMs
//! during warmup, still answers 200 on /health, then fails every decode
//! with HTTP 500 "Compute error." while the real cause (`Insufficient
//! Memory (kIOGPUCommandBufferCallbackErrorOutOfMemory)`) only appears
//! on stderr. Classification therefore looks at the stderr tail *and*
//! the HTTP error together, and OOM evidence outranks the generic
//! compute-error symptom.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EngineErrorKind {
    /// Metal/CUDA allocation failure (load, warmup, or decode time).
    OutOfMemory,
    /// Decode failed (HTTP 500 "Compute error.") with no OOM evidence.
    ComputeError,
    /// A request exceeded the per-slot context window.
    ContextExceeded,
    /// The engine cannot run this model, however healthy the file is.
    ///
    /// Usually a model newer than the llama.cpp the app bundles: the loader
    /// recognises the architecture name but expects a different tensor
    /// layout. Kept apart from every other kind because the remedy is the
    /// opposite one — re-downloading cannot help, and telling someone it
    /// might costs them the download twice.
    UnsupportedModel,
    /// The llama-server process exited.
    Crashed,
    /// An NVIDIA GPU is present but the engine cannot use it: the driver is
    /// older than the bundled CUDA build needs, missing, or CUDA failed to
    /// initialise at load. Not a failure of the engine — it keeps serving from
    /// the CPU — but a silent one, which is why it gets a dialog: an RTX 2080
    /// laptop on a 610-series driver ran every reply on the CPU with nothing
    /// to tell the player why (2026-11-10).
    GpuDriver,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EngineErrorContext {
    /// Model load / server startup.
    Load,
    /// Post-ready warmup probe.
    Warmup,
    /// Story dialogue generation (slots 3+).
    Dialogue,
    /// Helper calls (scoring, memory, media picks — slots 0-2).
    Helper,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SuggestedAction {
    PickSmallerModel,
    IncreaseContext,
    Retry,
    Report,
    /// Install the current NVIDIA driver (`GpuDriver`).
    UpdateDriver,
}

/// User-facing report of an engine failure. `user_message` and
/// `technical_summary` are short and popup-safe — the raw stderr tail
/// never goes in here (it belongs in the Transparency Pane details and
/// the engine log file only).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineErrorReport {
    pub kind: EngineErrorKind,
    pub user_message: String,
    /// The 1-3 fingerprint lines that drove the classification.
    pub technical_summary: String,
    pub model_name: Option<String>,
    pub context: EngineErrorContext,
    pub suggested_action: SuggestedAction,
}

/// Allocation-failure fingerprints, lowercase. Metal strings verified
/// against a captured b10173 incident log; CUDA strings are best-effort
/// until a Windows/NVIDIA pass (unmatched ones fall through to
/// ComputeError/Crashed, which still produce a useful dialog).
const OOM_FINGERPRINTS: &[&str] = &[
    // Metal
    "insufficient memory",
    "kiogpucommandbuffercallbackerroroutofmemory",
    "ggml_metal_graph_compute: command buffer",
    // Generic ggml/llama allocators
    "failed to allocate",
    "not enough space",
    "out of memory",
    // CUDA
    "cuda error: out of memory",
    "cuda_error_out_of_memory",
    "cudamalloc failed",
];

/// Wording confirmed against the captured b10173 incident log:
/// "request (7351 tokens) exceeds the available context size (4096 tokens)".
/// Still emitted verbatim by b10948 and b11721 (re-verified at each bump —
/// at b11721 by grepping the shipped dylibs' string tables, since the
/// failure can't be forced on demand).
const CONTEXT_FINGERPRINTS: &[&str] = &["exceeds the available context size"];

const COMPUTE_FINGERPRINTS: &[&str] = &[
    "compute error",
    "decode() failed",
    "llama_decode: failed to decode",
    "failed to compute graph",
    // b12242 Metal wording for a failed dispatch
    // (`ggml_metal_...: error: command buffer N failed with status S`); the
    // older `ggml_metal_graph_compute: command buffer` OOM spelling is gone
    // from the dylib string tables at that build.
    "error: command buffer",
];

/// The CUDA backend is present but found no usable device. Lowercase, from
/// `ggml-cuda.dll` at b12242: `%s: failed to initialize cuda: %s` and
/// `%s: found %d cuda devices (total vram: %zu mib):`. Both are normal on a
/// PC without an NVIDIA card (the x64 installer carries the CUDA backend for
/// everyone), so a match only means "driver problem" once `nvidia-smi` or
/// Windows has confirmed an NVIDIA adapter — see `tail_indicates_cuda_unavailable`.
const CUDA_UNAVAILABLE_FINGERPRINTS: &[&str] = &["failed to initialize cuda", "found 0 cuda devices"];

/// The model is structurally not loadable by this build.
///
/// `missing tensor` is the one that matters in practice: llama.cpp accepted
/// the architecture, built the tensor list it expected, and the file did not
/// have those tensors — an intact multi-gigabyte download that can never load
/// on this build. See `UNSUPPORTED_MODEL_TAIL` for the capture this came from.
///
/// Re-verified against b10948 sources at that bump, and against b11721's
/// shipped dylib string tables (2026-10-18): every OOM / compute / context /
/// unsupported-model fingerprint is still present there except
/// `unsupported architecture` and `error loading model architecture`.
/// `unknown architecture` is emitted by `llama-model.cpp`; the spellings
/// absent from the current build are kept only as belt-and-braces for a
/// user-supplied `models/llama-server` of some other vintage. A fingerprint
/// that never matches costs nothing; one that is missing costs a wrong
/// diagnosis.
const UNSUPPORTED_MODEL_FINGERPRINTS: &[&str] = &[
    "missing tensor",
    "unknown model architecture",
    "unsupported model architecture",
    "unknown architecture",
    "unsupported architecture",
    "error loading model architecture",
    "wrong number of tensors",
    "tensor not found",
];

fn matches_any(haystack: &str, fingerprints: &[&str]) -> bool {
    fingerprints.iter().any(|f| haystack.contains(f))
}

/// A line that reads like an allocation failure and is not one.
///
/// The CUDA backend asks for page-locked ("pinned") system RAM for host-side
/// buffers and, when the OS declines, logs
/// `failed to allocate N mib of pinned memory: …` (from `ggml-cuda.dll` at
/// b12242) and carries on with ordinary memory. A load that keeps gigabytes
/// of expert tensors in RAM is where that happens. Lowercase, like every
/// fingerprint here.
const NOT_OOM_FINGERPRINTS: &[&str] = &["of pinned memory"];

/// Whether the text carries allocation-failure evidence, judged line by line
/// so a benign line (see [`NOT_OOM_FINGERPRINTS`]) cannot stand in for one.
fn has_oom_evidence(lowercase: &str) -> bool {
    lowercase
        .lines()
        .any(|line| matches_any(line, OOM_FINGERPRINTS) && !matches_any(line, NOT_OOM_FINGERPRINTS))
}

/// Classify an engine failure from the recent stderr tail plus (optionally)
/// the HTTP error string the request saw.
///
/// Precedence: UnsupportedModel > OutOfMemory > ContextExceeded >
/// ComputeError > Other.
///
/// `UnsupportedModel` outranks even OOM, because it is the one diagnosis that
/// makes every other remedy wrong: a model this build cannot load will not
/// load with more memory, fewer slots, or a fresh download. Getting that
/// wrong sends someone to re-fetch tens of gigabytes of a perfectly good
/// file. OOM outranks the rest in turn, because a 500 "Compute error." (and
/// even a per-request context rejection) is a *symptom* when allocation
/// failures are present — the engine is in a bad state until relaunched.
/// `Crashed` is never returned here; [`classify_exit`] is the rule for an
/// observed process exit, and [`classify_failure`] picks between the two.
pub fn classify_engine_output(tail: &str, http_error: Option<&str>) -> EngineErrorKind {
    let tail = tail.to_lowercase();
    let http = http_error.map(str::to_lowercase).unwrap_or_default();

    if matches_any(&tail, UNSUPPORTED_MODEL_FINGERPRINTS)
        || matches_any(&http, UNSUPPORTED_MODEL_FINGERPRINTS)
    {
        EngineErrorKind::UnsupportedModel
    } else if has_oom_evidence(&tail) || has_oom_evidence(&http) {
        EngineErrorKind::OutOfMemory
    } else if matches_any(&http, CONTEXT_FINGERPRINTS) || matches_any(&tail, CONTEXT_FINGERPRINTS) {
        EngineErrorKind::ContextExceeded
    } else if matches_any(&http, COMPUTE_FINGERPRINTS) || matches_any(&tail, COMPUTE_FINGERPRINTS) {
        EngineErrorKind::ComputeError
    } else {
        EngineErrorKind::Other
    }
}

/// Classify a process exit. OOM evidence in the tail wins (SIGABRT from a
/// failed allocation is still an OOM to the user); otherwise any exit that
/// produced no recognizable fingerprint is a crash.
pub fn classify_exit(tail: &str) -> EngineErrorKind {
    match classify_engine_output(tail, None) {
        EngineErrorKind::Other => EngineErrorKind::Crashed,
        kind => kind,
    }
}

/// Classify a failure of a launched engine: a load, the warmup probe, or a
/// request.
///
/// `exited_unexpectedly` is a fact the caller asks the server for
/// (`LlamaServer::unexpected_exit`), never something read back out of an
/// error message. It is false while the process runs and false after the app
/// stopped it, so a deliberate stop cannot be classified as a crash here.
pub fn classify_failure(
    exited_unexpectedly: bool,
    tail: &str,
    http_error: Option<&str>,
) -> EngineErrorKind {
    if exited_unexpectedly {
        classify_exit(tail)
    } else {
        classify_engine_output(tail, http_error)
    }
}

/// True when the tail contains allocation-failure evidence. Used by the
/// startup-exit humanizer so its OOM wording keys off the same fingerprint
/// list as everything else.
/// llama-server's CUDA backend initialised with no device. Meaningful only
/// on a machine known to have an NVIDIA GPU (the caller checks).
pub fn tail_indicates_cuda_unavailable(tail: &str) -> bool {
    matches_any(&tail.to_lowercase(), CUDA_UNAVAILABLE_FINGERPRINTS)
}

pub fn tail_indicates_oom(tail: &str) -> bool {
    has_oom_evidence(&tail.to_lowercase())
}

/// True when the tail shows the engine structurally cannot read this model.
pub fn tail_indicates_unsupported_model(tail: &str) -> bool {
    matches_any(&tail.to_lowercase(), UNSUPPORTED_MODEL_FINGERPRINTS)
}

/// Up to `max` distinct trimmed lines from `tail` that contain a known
/// fingerprint — the evidence for `technical_summary`, without dumping
/// the whole tail.
pub fn matched_fingerprint_lines(tail: &str, max: usize) -> Vec<String> {
    let all: Vec<&str> = OOM_FINGERPRINTS
        .iter()
        .chain(UNSUPPORTED_MODEL_FINGERPRINTS)
        .chain(CONTEXT_FINGERPRINTS)
        .chain(COMPUTE_FINGERPRINTS)
        .copied()
        .collect();
    let mut lines = Vec::new();
    for line in tail.lines() {
        let lower = line.to_lowercase();
        if matches_any(&lower, &all) && !matches_any(&lower, NOT_OOM_FINGERPRINTS) {
            let trimmed = line.trim().to_string();
            if !lines.contains(&trimmed) {
                lines.push(trimmed);
                if lines.len() >= max {
                    break;
                }
            }
        }
    }
    lines
}

/// Build the popup-safe report for a classified failure.
pub fn build_report(
    kind: EngineErrorKind,
    model_name: Option<String>,
    context: EngineErrorContext,
    tail: &str,
    http_error: Option<&str>,
) -> EngineErrorReport {
    let display_model = model_name.as_deref().unwrap_or("the current model");
    let (user_message, suggested_action) = match kind {
        EngineErrorKind::OutOfMemory => (
            format!(
                "Model {} appears too large for your available memory.",
                display_model
            ),
            SuggestedAction::PickSmallerModel,
        ),
        // llama-server rejects the whole request (HTTP 400, nothing generated)
        // when the prompt alone is longer than one slot's context; a larger
        // per-slot context is the only fix. Fewer characters doesn't shrink a
        // slot — it only frees memory to afford a bigger one.
        EngineErrorKind::ContextExceeded => (
            "This scene has more text than the AI can read at once. \
             Raise Context Size in Settings to fix it. A larger context uses more memory \
             for every character, so if memory is tight, a story with fewer characters \
             leaves room for it."
                .to_string(),
            SuggestedAction::IncreaseContext,
        ),
        EngineErrorKind::ComputeError => (
            "The AI engine hit a compute error while generating. \
             This is often a memory problem in disguise — a smaller model may run more reliably."
                .to_string(),
            SuggestedAction::Retry,
        ),
        EngineErrorKind::UnsupportedModel => (
            "This model needs a newer AI engine than the app includes. The download \
             is fine — the engine recognises the model family but expects a different \
             internal layout, so no other size of the same model will work either. \
             Choose a different model."
                .to_string(),
            SuggestedAction::PickSmallerModel,
        ),
        EngineErrorKind::Crashed => (
            "The AI engine stopped unexpectedly.".to_string(),
            SuggestedAction::Retry,
        ),
        EngineErrorKind::GpuDriver => (
            format!(
                "Update your NVIDIA driver to use Agentic Story. The AI engine needs NVIDIA \
                 driver {} or newer; until you update, it may run slowly, or not at all.",
                crate::llm::hardware::MIN_NVIDIA_DRIVER_MAJOR
            ),
            SuggestedAction::UpdateDriver,
        ),
        EngineErrorKind::Other => (
            "The AI engine reported an error.".to_string(),
            SuggestedAction::Report,
        ),
    };

    let mut evidence = matched_fingerprint_lines(tail, 3);
    if evidence.is_empty() {
        if let Some(http) = http_error {
            let mut line = http.trim().to_string();
            if line.len() > 200 {
                // A crash has no fingerprint line, so this is where the
                // app's own exit message lands, and that text is not ASCII.
                let mut end = 200;
                while !line.is_char_boundary(end) {
                    end -= 1;
                }
                line.truncate(end);
            }
            if !line.is_empty() {
                evidence.push(line);
            }
        }
    }

    EngineErrorReport {
        kind,
        user_message,
        technical_summary: evidence.join("\n"),
        model_name,
        context,
        suggested_action: suggested_action_override(kind, context, suggested_action),
    }
}

/// A compute error or a crash during load/warmup means the model never
/// worked at all — suggest scaling down rather than retrying the same doomed
/// launch. A crash mid-story keeps `Retry`: the model was working, and
/// something else on the machine may have taken its memory.
fn suggested_action_override(
    kind: EngineErrorKind,
    context: EngineErrorContext,
    action: SuggestedAction,
) -> SuggestedAction {
    match (kind, context) {
        (EngineErrorKind::ComputeError, EngineErrorContext::Load)
        | (EngineErrorKind::ComputeError, EngineErrorContext::Warmup)
        | (EngineErrorKind::Crashed, EngineErrorContext::Load)
        | (EngineErrorKind::Crashed, EngineErrorContext::Warmup) => {
            SuggestedAction::PickSmallerModel
        }
        _ => action,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verbatim excerpt from the captured 2026-08-15 incident log
    /// (llama-server b10173, Metal, 26B model on a 24GB Mac).
    const METAL_OOM_TAIL: &str = "\
0.05.260.254 E ggml_metal_synchronize: error: command buffer 0 failed with status 5
0.05.260.257 E error: Insufficient Memory (00000008:kIOGPUCommandBufferCallbackErrorOutOfMemory)
0.05.261.079 E ggml_metal_graph_compute: backend is in error state from a previous command buffer failure - recreate the backend to recover
0.05.261.080 E graph_compute: ggml_backend_sched_graph_compute_async failed with error -1
0.05.261.081 E process_ubatch: failed to compute graph, compute status: -1
0.05.261.088 E llama_decode: failed to decode, ret = -3
0.05.742.367 E srv        decode: Compute error. off = 0, n_batch = 512, ret = -3
0.05.742.369 E srv    send_error: task id = 0, error: Compute error.";

    const CUDA_OOM_TAIL: &str = "\
ggml_backend_cuda_buffer_type_alloc_buffer: allocating 18432.00 MiB on device 0: cudaMalloc failed: out of memory
llama_kv_cache_init: failed to allocate buffer for kv cache
llama_init_from_model: failed to initialize the context: failed to allocate memory for kv cache";

    /// Verbatim from the same incident log (task 12).
    const CONTEXT_TAIL: &str = "\
0.08.358.524 E srv    send_error: task id = 12, error: request (7351 tokens) exceeds the available context size (4096 tokens), try increasing it";

    const DYLD_TAIL: &str = "\
dyld[12345]: Library not loaded: @rpath/libllama.dylib
  Referenced from: /Applications/Agentic Story.app/Contents/MacOS/llama-server";

    #[test]
    fn metal_oom_tail_classifies_as_oom() {
        assert_eq!(
            classify_engine_output(METAL_OOM_TAIL, None),
            EngineErrorKind::OutOfMemory
        );
    }

    #[test]
    fn cuda_oom_tail_classifies_as_oom() {
        assert_eq!(
            classify_engine_output(CUDA_OOM_TAIL, None),
            EngineErrorKind::OutOfMemory
        );
    }

    /// Composed from `ggml-cuda.dll`'s b12242 format strings
    /// (`%s: failed to initialize cuda: %s`, `%s: found %d cuda devices …`)
    /// with the runtime's own message for a driver older than the toolkit.
    /// A healthy load (`found 1 CUDA devices`) must not match: the x64
    /// installer gives every PC the CUDA backend, NVIDIA card or not.
    #[test]
    fn cuda_init_failure_reads_as_gpu_unavailable_but_a_device_does_not() {
        let old_driver = "0.00.071.959 I ggml_cuda_init: failed to initialize CUDA: CUDA driver version is insufficient for CUDA runtime version";
        let no_device = "0.00.116.121 I ggml_cuda_init: found 0 CUDA devices (Total VRAM: 0 MiB):";
        let healthy = "0.00.116.121 I ggml_cuda_init: found 1 CUDA devices (Total VRAM: 20840 MiB):";
        assert!(tail_indicates_cuda_unavailable(old_driver));
        assert!(tail_indicates_cuda_unavailable(no_device));
        assert!(!tail_indicates_cuda_unavailable(healthy));
        // Not an OOM, not a crash: the server keeps running on the CPU.
        assert!(!tail_indicates_oom(old_driver));
        assert_eq!(classify_engine_output(old_driver, None), EngineErrorKind::Other);
    }

    #[test]
    fn gpu_driver_report_tells_the_player_to_update() {
        let report = build_report(EngineErrorKind::GpuDriver, None, EngineErrorContext::Load, "", None);
        assert!(report.user_message.contains("Update your NVIDIA driver"));
        assert!(report.user_message.contains(&crate::llm::hardware::MIN_NVIDIA_DRIVER_MAJOR.to_string()));
        assert_eq!(report.suggested_action, SuggestedAction::UpdateDriver);
    }

    #[test]
    fn context_rejection_classifies_as_context_exceeded() {
        assert_eq!(
            classify_engine_output(CONTEXT_TAIL, None),
            EngineErrorKind::ContextExceeded
        );
        assert_eq!(
            classify_engine_output(
                "",
                Some("llama-server error 400: request (7351 tokens) exceeds the available context size (4096 tokens)")
            ),
            EngineErrorKind::ContextExceeded
        );
        // b11721 wording (captured 2026-10-19), which itself says "try increasing it".
        assert_eq!(
            classify_engine_output(
                "",
                Some("llama-server error 400: request (1213 tokens) exceeds the available context size (512 tokens), try increasing it")
            ),
            EngineErrorKind::ContextExceeded
        );
    }

    /// An overflow is fixed by a LARGER per-slot context; the message used to
    /// tell players to lower it, which makes every later reply fail too.
    #[test]
    fn context_overflow_advises_raising_context_size() {
        let report = build_report(
            EngineErrorKind::ContextExceeded,
            None,
            EngineErrorContext::Dialogue,
            "",
            None,
        );
        assert_eq!(report.suggested_action, SuggestedAction::IncreaseContext);
        assert!(report.user_message.contains("Raise Context Size"));
        assert!(!report.user_message.to_lowercase().contains("lower"));
    }

    #[test]
    fn compute_error_without_oom_evidence_is_compute_error() {
        assert_eq!(
            classify_engine_output("", Some("llama-server error 500 (server_error): Compute error.")),
            EngineErrorKind::ComputeError
        );
    }

    #[test]
    fn oom_outranks_compute_error() {
        // The observed failure mode: 500 "Compute error." over HTTP while the
        // stderr tail carries the real Metal OOM evidence.
        assert_eq!(
            classify_engine_output(
                METAL_OOM_TAIL,
                Some("llama-server error 500 (server_error): Compute error.")
            ),
            EngineErrorKind::OutOfMemory
        );
    }

    #[test]
    fn oom_outranks_context_rejection() {
        // Same incident: one request was rejected for context while the engine
        // was OOM-broken — the systemic condition wins.
        let mixed = format!("{}\n{}", METAL_OOM_TAIL, CONTEXT_TAIL);
        assert_eq!(
            classify_engine_output(&mixed, None),
            EngineErrorKind::OutOfMemory
        );
    }

    #[test]
    fn unknown_tail_is_other_but_exit_is_crashed() {
        assert_eq!(classify_engine_output(DYLD_TAIL, None), EngineErrorKind::Other);
        assert_eq!(classify_exit(DYLD_TAIL), EngineErrorKind::Crashed);
        assert_eq!(classify_exit(METAL_OOM_TAIL), EngineErrorKind::OutOfMemory);
    }

    /// The exit is a fact the caller supplies. Without it nothing here can
    /// produce `Crashed`, whatever the error text says.
    #[test]
    fn only_an_observed_exit_is_a_crash() {
        let refused = Some("Request failed: error sending request: connection refused");
        assert_eq!(classify_failure(true, DYLD_TAIL, refused), EngineErrorKind::Crashed);
        assert_eq!(classify_failure(true, "", refused), EngineErrorKind::Crashed);
        // Same failed request, process still there (or stopped by the app).
        assert_eq!(classify_failure(false, DYLD_TAIL, refused), EngineErrorKind::Other);
        assert_eq!(
            classify_failure(false, "", Some("llama-server failed to start (signal: 9 (SIGKILL))")),
            EngineErrorKind::Other
        );
    }

    /// A process that aborts on a failed allocation exited too, and it is
    /// still an out-of-memory failure to the player.
    #[test]
    fn an_exit_with_evidence_keeps_its_diagnosis() {
        assert_eq!(classify_failure(true, METAL_OOM_TAIL, None), EngineErrorKind::OutOfMemory);
        assert_eq!(classify_failure(true, CUDA_OOM_TAIL, None), EngineErrorKind::OutOfMemory);
        assert_eq!(
            classify_failure(true, UNSUPPORTED_MODEL_TAIL, None),
            EngineErrorKind::UnsupportedModel
        );
    }

    #[test]
    fn a_crash_before_the_first_token_suggests_a_smaller_model() {
        for context in [EngineErrorContext::Load, EngineErrorContext::Warmup] {
            let report = build_report(EngineErrorKind::Crashed, None, context, "", None);
            assert_eq!(report.suggested_action, SuggestedAction::PickSmallerModel, "{context:?}");
        }
        // Mid-story the model was working: retrying is a fair first move.
        let report =
            build_report(EngineErrorKind::Crashed, None, EngineErrorContext::Dialogue, "", None);
        assert_eq!(report.suggested_action, SuggestedAction::Retry);
        assert_eq!(report.user_message, "The AI engine stopped unexpectedly.");
    }

    /// A crash has no fingerprint line, so the summary falls back to the
    /// error text. Cutting that at a fixed byte must not split a character.
    #[test]
    fn a_long_error_is_cut_on_a_character_boundary() {
        let error = format!("{}—{}", "x".repeat(199), "y".repeat(50));
        let report =
            build_report(EngineErrorKind::Crashed, None, EngineErrorContext::Load, "", Some(&error));
        assert_eq!(report.technical_summary, "x".repeat(199));
    }

    #[test]
    fn report_never_contains_the_tail() {
        let report = build_report(
            EngineErrorKind::OutOfMemory,
            Some("gemma-4-26b-Q6_K.gguf".to_string()),
            EngineErrorContext::Warmup,
            METAL_OOM_TAIL,
            None,
        );
        assert!(report.user_message.contains("gemma-4-26b-Q6_K.gguf"));
        // Evidence lines only — never the full tail.
        assert!(report.technical_summary.lines().count() <= 3);
        assert!(!report.technical_summary.contains("send_error"));
        assert_eq!(report.suggested_action, SuggestedAction::PickSmallerModel);
    }

    #[test]
    fn evidence_lines_are_the_matched_ones() {
        let lines = matched_fingerprint_lines(METAL_OOM_TAIL, 3);
        assert!(lines.len() <= 3);
        // The synchronize line above the OOM (`error: command buffer 0 failed
        // with status 5`) is the Metal dispatch-failure symptom and matches
        // the compute fingerprint added at b12242; the Metal OOM itself is
        // the line after it. Both belong in the evidence, in log order.
        assert!(lines[0].contains("error: command buffer"), "{lines:?}");
        assert!(lines[1].contains("Insufficient Memory"), "{lines:?}");
        // Classification is unaffected: OOM evidence outranks the symptom.
        assert_eq!(
            classify_engine_output(METAL_OOM_TAIL, None),
            EngineErrorKind::OutOfMemory
        );
    }

    #[test]
    fn warmup_compute_error_suggests_smaller_model() {
        let report = build_report(
            EngineErrorKind::ComputeError,
            None,
            EngineErrorContext::Warmup,
            "",
            Some("Chat completion failed (500): Compute error."),
        );
        assert_eq!(report.suggested_action, SuggestedAction::PickSmallerModel);
        // Falls back to the HTTP error as evidence when the tail has none.
        assert!(report.technical_summary.contains("Compute error"));
    }

    /// Verbatim from a real failure: an early Qwen3.8-27B GGUF against b10173.
    /// The file was a complete, correct 25 GB download; the engine knew the
    /// `qwen35` architecture but expected hybrid-SSM tensors that build of the
    /// *file* did not carry.
    ///
    /// Historical. Re-checked at the b10948 bump: this no longer reproduces —
    /// b10173 and b10948 both load the current `Qwen3.8-27B-UD-Q6_K_XL.gguf`
    /// without complaint, the file having since been re-uploaded. Kept as a
    /// fixture because the *classification* it pins down is what matters and is
    /// unchanged: an intact download that this engine structurally cannot read
    /// must never be reported as corrupt. Do not read it as a current claim
    /// about Qwen3.8 support.
    const UNSUPPORTED_MODEL_TAIL: &str = "\
[stderr] llama_model_loader: - kv   0:                       general.architecture str              = qwen35
[stderr] llama_model_load: error loading model: missing tensor 'blk.64.ssm_conv1d.weight'
[stderr] llama_model_load_from_file_impl: failed to load model
[stderr] common_init_from_params: failed to load model '/Users/x/models/Qwen3.8-27B-UD-Q6_K_XL.gguf'
[stderr] srv    load_model: failed to load model, '/Users/x/models/Qwen3.8-27B-UD-Q6_K_XL.gguf'
[stderr] main: exiting due to model loading error";

    #[test]
    fn a_model_this_build_cannot_read_is_not_a_corrupt_download() {
        assert_eq!(
            classify_engine_output(UNSUPPORTED_MODEL_TAIL, None),
            EngineErrorKind::UnsupportedModel
        );

        let report = build_report(
            EngineErrorKind::UnsupportedModel,
            Some("Qwen3.8-27B-UD-Q6_K_XL.gguf".to_string()),
            EngineErrorContext::Load,
            UNSUPPORTED_MODEL_TAIL,
            None,
        );
        // The advice that cost a 25 GB re-download must not appear.
        let message = report.user_message.to_lowercase();
        assert!(!message.contains("corrupt"), "{}", report.user_message);
        assert!(
            !message.contains("downloading again") && !message.contains("download it again"),
            "{}",
            report.user_message
        );
        assert!(message.contains("different model"), "{}", report.user_message);
        // The tensor line is the evidence worth keeping.
        assert!(report.technical_summary.contains("missing tensor"));
    }

    /// This failure also prints `failed to load model`, which the generic
    /// load-failure wording keys off — the specific diagnosis has to win.
    #[test]
    fn unsupported_model_outranks_the_generic_load_failure() {
        assert!(super::tail_indicates_unsupported_model(UNSUPPORTED_MODEL_TAIL));
        assert!(UNSUPPORTED_MODEL_TAIL.contains("failed to load model"));
    }

    /// An out-of-memory failure during load also prints loader errors, but
    /// it is a memory problem and its own advice still applies.
    #[test]
    fn an_oom_during_load_is_still_an_oom() {
        let tail = "llama_model_load: error loading model\nggml_metal: failed to allocate buffer";
        assert_eq!(
            classify_engine_output(tail, None),
            EngineErrorKind::OutOfMemory
        );
    }

    /// CUDA failing to page-lock host memory falls back to ordinary RAM and
    /// keeps going. The format string is `ggml-cuda.dll`'s at b12242
    /// (`%s: failed to allocate %.2f mib of pinned memory: %s`); it contains
    /// the generic `failed to allocate` fingerprint, and a load that keeps
    /// its experts in RAM can print it. Reading it as an OOM would record a
    /// later, unrelated failure as a memory ceiling for the model. No capture
    /// of the line exists yet — the middle line below is that format string
    /// filled in, not a log excerpt.
    #[test]
    fn a_pinned_memory_fallback_is_not_an_oom() {
        let tail = "\
0.04.710.049 I load_tensors:        CUDA0 model buffer size =  2459.27 MiB
0.04.711.203 D ggml_cuda_host_malloc: failed to allocate 14436.14 MiB of pinned memory: out of memory
0.04.712.000 I load_tensors:          CPU model buffer size = 14436.14 MiB";
        assert!(!tail_indicates_oom(tail));
        assert_eq!(classify_engine_output(tail, None), EngineErrorKind::Other);
        assert!(matched_fingerprint_lines(tail, 3).is_empty());

        // A real allocation failure beside it is still one.
        let with_real = format!("{tail}\nllama_kv_cache_init: failed to allocate buffer for kv cache");
        assert_eq!(classify_engine_output(&with_real, None), EngineErrorKind::OutOfMemory);
        assert_eq!(matched_fingerprint_lines(&with_real, 3).len(), 1);
    }

    /// Verbatim from the RTX Spark (`--cpu-moe`, 14.4 GiB of experts pinned):
    /// here the pinned allocation succeeded and CUDA itself then ran out.
    /// That is a true out-of-memory failure and must keep reading as one.
    #[test]
    fn the_spark_pinned_load_failure_is_an_oom() {
        let tail = include_str!("../../tests-fixtures/llama_logs/n1x_cpu_moe_pinned.log");
        assert!(tail.contains("CUDA error: out of memory"));
        assert_eq!(classify_engine_output(tail, None), EngineErrorKind::OutOfMemory);
    }
}
