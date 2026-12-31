//! llama-server process management
//!
//! Handles spawning, monitoring, and graceful shutdown of the llama-server subprocess.
//!
//! Uses a PID file (`userdata/llama-server.pid`) to track the spawned process.
//! On startup, any stale process from a previous session (e.g., after a crash or
//! dev-mode recompile) is killed before spawning a new one.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use tokio::process::{Child, Command};
use tokio::sync::{Mutex, RwLock};

use super::child_log::{pump_child_stream, rotate, ChildLogWriter, OutputTail};
use super::measure::{FootprintCollector, MeasuredFootprint, PromptSizeObserver, SlotPromptPeak};
use super::types::{HealthResponse, ServerStatus};

/// How often to probe `GET /health` while waiting for the server to come up.
const PROBE_INTERVAL: Duration = Duration::from_millis(250);
/// Per-probe HTTP budget; a hung probe delays death detection by at most this.
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);

/// Configuration for launching llama-server
#[derive(Debug, Clone)]
pub struct ServerConfig {
    /// Path to the llama-server binary
    pub binary_path: PathBuf,
    /// Path to the GGUF model file
    pub model_path: PathBuf,
    /// Port to run the server on (0 = auto-select)
    pub port: u16,
    /// Number of GPU layers to offload (None = auto)
    pub n_gpu_layers: Option<u32>,
    /// Context size in tokens
    pub ctx_size: u32,
    /// Number of parallel slots
    pub n_parallel: u32,
    /// Enable continuous batching
    pub cont_batching: bool,
    /// Path for persisting KV cache slot state across sessions.
    /// When set, llama-server saves/restores slot state to this directory,
    /// enabling instant resume without re-prefilling the prompt.
    pub slot_save_path: Option<PathBuf>,
    /// Path to a multimodal projector (mmproj) GGUF for VLM mode.
    /// When set, llama-server starts with `--mmproj <path>` for vision support.
    pub mmproj_path: Option<PathBuf>,
    /// Image tokens per picture for the projector (`--image-min-tokens` and
    /// `--image-max-tokens`). Only meaningful with `mmproj_path`; `None`
    /// keeps the model's own default.
    pub image_tokens: Option<u32>,
    /// Speculative-decoding head to draft tokens with. `None` disables
    /// speculation entirely, which is always a valid way to run.
    pub draft: Option<DraftConfig>,
    /// Device memory, in MiB, llama.cpp's fitter must leave free
    /// (`--fit-target`). `None` keeps llama.cpp's own 1024 MiB. Only ever set
    /// from the `AGENTIC_FIT_TARGET_MIB` developer knob, to make a large
    /// machine place a model as a small card would.
    pub fit_target_mib: Option<u32>,
}

/// Speculative decoding via a draft model (MTP head).
///
/// llama-server drafts `n_max` tokens with the small head, then verifies them
/// against the real model in one batch. Accepted drafts are free tokens; the
/// output is identical to running without it.
#[derive(Debug, Clone)]
pub struct DraftConfig {
    /// The draft/MTP GGUF, paired to the main model by
    /// `crate::llm::gguf::draft_pairs_with`.
    pub model_path: PathBuf,
    /// `--spec-type` value, e.g. `draft-mtp`.
    pub spec_type: String,
    /// Tokens to draft per step. llama.cpp's own default is 3.
    pub n_max: u32,
}

/// Tokens drafted per decode step. Gemma 4's MTP head has 4 predict layers,
/// so 4 is the most it can offer; llama.cpp's generic default is 3.
pub const DEFAULT_DRAFT_N_MAX: u32 = 4;

/// Logical and physical batch size passed to llama-server.
///
/// Also feeds KV-cache estimation: a sliding-window cache is sized at
/// `window + batch` cells, so this value is part of the memory math, not just
/// a throughput knob.
pub const LLAMA_BATCH_SIZE: u32 = 512;

/// llama.cpp log verbosity. 4 is the lowest level that emits the allocation
/// report the fit calibrator reads; see `build_args`.
pub const LLAMA_LOG_VERBOSITY: u32 = 4;

/// The only `--spec-type` the app uses. The other draft-model types
/// (`draft-eagle3`, `draft-dflash`, …) need differently-built heads, and the
/// n-gram types need no head at all — neither is wired up.
pub const SPEC_TYPE_MTP: &str = "draft-mtp";

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            binary_path: PathBuf::new(),
            model_path: PathBuf::new(),
            port: 0,
            n_gpu_layers: None,
            ctx_size: 4096,
            n_parallel: 1,
            cont_batching: true,
            slot_save_path: None,
            mmproj_path: None,
            image_tokens: None,
            draft: None,
            fit_target_mib: None,
        }
    }
}

/// Whether llama-server ended up doing speculative decoding.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeculationStatus {
    /// No draft head was configured — nothing was asked for.
    NotRequested,
    /// llama-server initialized draft contexts. Replies decode faster.
    Active,
    /// llama-server declined the head and is running without it. Not a
    /// failure: generation is correct, just at the usual speed.
    Refused,
    /// Requested, but the log said neither either way.
    Unknown,
}

/// llama-server lines meaning speculation did NOT take effect.
///
/// Deliberately does not include `[spec] failed to measure draft model
/// memory`, which b10173 emits on Metal for a perfectly working setup — the
/// draft head cannot be instantiated standalone for the memory-fitting pass,
/// but loads fine afterwards against the real context.
const SPECULATION_REFUSED_MARKERS: &[&str] = &[
    "speculative decoding not supported by this context",
    "speculative decoding context not initialized",
    "speculative decoding is not supported by multimodal",
    "speculative decoding is not supported with multimodal",
    "failed to load draft model",
];

/// llama-server lines meaning speculation IS running.
///
/// Several vocabularies, because they differ by build *and* by which kind of
/// drafter is in play. A separate draft GGUF is announced as it loads; a model
/// carrying its own MTP/nextn layer (Qwen3.8 and friends) never loads a second
/// model and says "creating MTP draft context" instead — matching only the
/// former reported a working built-in-MTP setup as `Unknown`. Both paths then
/// log the per-slot "context initialized" line and per-request acceptance.
///
/// Verified against real b10948 and b11721 runs (`B11721_MTP_TAIL`) —
/// **re-verify when `LLAMA_VERSION` changes**, since a silently unmatched
/// marker downgrades a working setup to `Unknown`. Note b11721's binaries no
/// longer carry the "not supported by multimodal" refusal wording at all
/// (speculation with a projector is now attempted, with a quality warning);
/// the app still never emits the spec flags alongside `--mmproj`.
/// Markers are compared against a lowercased line, so they must be written in
/// lowercase — llama.cpp's own wording is "creating MTP draft context".
const SPECULATION_ACTIVE_MARKERS: &[&str] = &[
    "common_speculative_init_result: loading draft model",
    "common_speculative_init_result: creating mtp draft context",
    "speculative decoding context initialized",
    "draft acceptance =",
];

/// Watches output for evidence that speculative decoding did or did not
/// engage.
///
/// Streaming rather than scanning the tail afterwards, because the evidence
/// does not survive there: llama.cpp announces the draft model *before* it
/// dumps that model's metadata, and at the verbosity the fit calibrator needs
/// a draft-enabled launch runs to ~450 lines with the announcement 227 lines
/// from the end — comfortably outside the bounded tail. Scanning would report
/// a perfectly working setup as `Unknown`.
#[derive(Debug, Default)]
pub struct SpeculationWatcher {
    active: bool,
    refused: bool,
}

impl SpeculationWatcher {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn observe(&mut self, line: &str) {
        if !line.to_lowercase().contains("draft") && !line.to_lowercase().contains("speculative") {
            return;
        }
        let lower = line.to_lowercase();
        if SPECULATION_REFUSED_MARKERS
            .iter()
            .any(|marker| lower.contains(marker))
        {
            self.refused = true;
        } else if SPECULATION_ACTIVE_MARKERS
            .iter()
            .any(|marker| lower.contains(marker))
        {
            self.active = true;
        }
    }

    /// Refusals win: a run showing both has fallen back, and the pessimistic
    /// reading is the honest one.
    pub fn status(&self, requested: bool) -> SpeculationStatus {
        if !requested {
            SpeculationStatus::NotRequested
        } else if self.refused {
            SpeculationStatus::Refused
        } else if self.active {
            SpeculationStatus::Active
        } else {
            SpeculationStatus::Unknown
        }
    }
}

/// Read speculation state out of a block of llama-server output.
///
/// Kept as the pure form of the rule the streaming [`SpeculationWatcher`]
/// applies, so both share one definition of what the markers mean. Test-only:
/// the live path streams lines through the watcher itself.
#[cfg(test)]
pub fn classify_speculation(tail: &str, requested: bool) -> SpeculationStatus {
    let mut watcher = SpeculationWatcher::new();
    for line in tail.lines() {
        watcher.observe(line);
    }
    watcher.status(requested)
}

/// Get the path to the PID file for tracking the llama-server process.
/// Machine-local: a user folder on a network share may be used by another
/// computer, and a PID from there would point at an unrelated local process.
fn pid_file_path() -> PathBuf {
    crate::fs::get_paths().machine_local_dir().join("llama-server.pid")
}

/// Write the llama-server PID to the PID file.
fn write_pid_file(pid: u32) {
    let path = pid_file_path();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Err(e) = std::fs::write(&path, pid.to_string()) {
        log::warn!("Failed to write PID file {}: {}", path.display(), e);
    }
}

/// Remove the PID file.
fn remove_pid_file() {
    let path = pid_file_path();
    let _ = std::fs::remove_file(&path);
}

/// Check if a process with the given PID is still alive.
#[cfg(unix)]
fn is_pid_alive(pid: u32) -> bool {
    use nix::sys::signal::kill;
    use nix::unistd::Pid;
    kill(Pid::from_raw(pid as i32), None).is_ok()
}

#[cfg(windows)]
fn is_pid_alive(pid: u32) -> bool {
    crate::proc::hide_window(
        std::process::Command::new("tasklist").args(["/FI", &format!("PID eq {}", pid), "/NH"]),
    )
    .output()
        .ok()
        .map(|o| {
            let out = String::from_utf8_lossy(&o.stdout);
            out.contains(&pid.to_string())
        })
        .unwrap_or(false)
}

/// Check if the process with the given PID is a llama-server.
#[cfg(unix)]
fn is_pid_llama_server(pid: u32) -> bool {
    std::process::Command::new("ps")
        .args(["-p", &pid.to_string(), "-o", "comm="])
        .output()
        .ok()
        .and_then(|o| {
            if o.status.success() {
                Some(String::from_utf8_lossy(&o.stdout).to_string())
            } else {
                None
            }
        })
        .map(|comm| comm.trim().contains("llama-server"))
        .unwrap_or(false)
}

#[cfg(windows)]
fn is_pid_llama_server(pid: u32) -> bool {
    crate::proc::hide_window(
        std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {}", pid), "/FO", "CSV", "/NH"]),
    )
    .output()
        .ok()
        .map(|o| {
            let out = String::from_utf8_lossy(&o.stdout);
            out.to_lowercase().contains("llama-server")
        })
        .unwrap_or(false)
}

/// Kill a process gracefully, then force-kill if it doesn't exit.
#[cfg(unix)]
fn kill_pid_graceful(pid: u32) {
    use nix::sys::signal::{kill, Signal};
    use nix::unistd::Pid;

    let nix_pid = Pid::from_raw(pid as i32);
    let _ = kill(nix_pid, Signal::SIGTERM);

    // Give it a moment to exit, then force kill
    std::thread::sleep(Duration::from_millis(500));
    if kill(nix_pid, None).is_ok() {
        log::info!("Force-killing stale llama-server (PID {})", pid);
        let _ = kill(nix_pid, Signal::SIGKILL);
    }
}

#[cfg(windows)]
fn kill_pid_graceful(pid: u32) {
    // taskkill without /F sends WM_CLOSE (graceful)
    let _ = crate::proc::hide_window(
        std::process::Command::new("taskkill").args(["/PID", &pid.to_string()]),
    )
    .output();

    std::thread::sleep(Duration::from_millis(500));

    if is_pid_alive(pid) {
        log::info!("Force-killing stale llama-server (PID {})", pid);
        let _ = crate::proc::hide_window(
            std::process::Command::new("taskkill").args(["/F", "/PID", &pid.to_string()]),
        )
        .output();
    }
}

/// Kill any stale llama-server process from a previous session.
///
/// This handles the case where the Tauri app was killed (e.g., during dev-mode
/// recompile) without getting a chance to run cleanup. Call this early at startup.
pub fn kill_stale_server() {
    if let Some(pid) = recorded_server_pid() {
        log::info!("Killing stale llama-server (PID {})", pid);
        kill_pid_graceful(pid);
        remove_pid_file();
    }
}

/// App exit: kill a llama-server the exit path could not reach through its
/// own handle, without waiting for it to die.
///
/// A load still in flight owns its server and has not published it, so the
/// handle route (`LlamaServer::kill_now`) misses it; the PID file names it.
/// Returns at once when there is no PID file, which is the case after
/// `kill_now` or `stop`.
pub fn kill_server_at_exit() {
    if let Some(pid) = recorded_server_pid() {
        log::info!("App exiting: killing llama-server (PID {})", pid);
        kill_pid_now(pid);
        remove_pid_file();
    }
}

/// The PID in the PID file when it still names a running llama-server.
/// A file that names anything else is stale and is removed.
fn recorded_server_pid() -> Option<u32> {
    let path = pid_file_path();
    // No PID file = nothing to clean up
    let pid_str = std::fs::read_to_string(&path).ok()?;

    let pid: u32 = match pid_str.trim().parse() {
        Ok(p) => p,
        Err(_) => {
            log::warn!("Invalid PID file contents: {:?}", pid_str);
            remove_pid_file();
            return None;
        }
    };

    if !is_pid_alive(pid) {
        log::info!(
            "Stale PID {} is no longer running, cleaning up PID file",
            pid
        );
        remove_pid_file();
        return None;
    }

    if !is_pid_llama_server(pid) {
        log::info!(
            "PID {} is not a llama-server, cleaning up stale PID file",
            pid
        );
        remove_pid_file();
        return None;
    }

    Some(pid)
}

/// Kill a process outright and return without waiting for it.
#[cfg(unix)]
fn kill_pid_now(pid: u32) {
    use nix::sys::signal::{kill, Signal};
    use nix::unistd::Pid;
    let _ = kill(Pid::from_raw(pid as i32), Signal::SIGKILL);
}

#[cfg(windows)]
fn kill_pid_now(pid: u32) {
    let _ = crate::proc::hide_window(
        std::process::Command::new("taskkill").args(["/F", "/PID", &pid.to_string()]),
    )
    .spawn();
}

/// Translate a llama-server exit status into a message a user can act on.
///
/// `output_tail` is the last lines llama-server printed before exiting —
/// these usually contain the real reason (e.g. "failed to load model",
/// "unknown architecture", "out of memory") and drive the fingerprint match.
/// The tail itself is NOT included in the returned message: raw engine
/// output belongs in the engine log file and the Transparency Pane details,
/// never in user-facing error text.
fn humanize_llama_exit(status: std::process::ExitStatus, output_tail: &str) -> String {
    // Try to recognise common stderr fingerprints before falling back to raw output.
    let lower = output_tail.to_lowercase();
    let hint = if lower.contains("no backends are loaded") {
        // ggml found no ggml-cpu*/GPU backend DLL beside the executable, so it
        // failed before reading the model — the file is not the problem. The
        // generic load-failure arm below ("corrupted, download again") sent
        // someone to re-download a healthy multi-gigabyte model for this.
        Some(
            "llama-server couldn't find its backend libraries (the ggml-cpu / ggml-cuda / \
            ggml-vulkan DLLs next to llama-server.exe), so it never opened the model — the model file is fine. \
            Reinstall Agentic Story; in a dev checkout, re-run scripts/build-windows.ps1 -Dev.",
        )
    } else if lower.contains("dyld")
        || lower.contains("library not loaded")
        || lower.contains("image not found")
    {
        Some(
            "llama-server couldn't find one of its dynamic libraries. \
            The app bundle may be missing the llama.cpp dylibs next to the binary — \
            try reinstalling Agentic Story.",
        )
    } else if crate::llm::engine_error::tail_indicates_oom(output_tail) {
        // Fingerprint list lives in engine_error.rs — one source of truth
        // shared with the warmup/streaming classification paths. Checked
        // before the load-failure arm: an OOM during load also prints
        // llama_model_load errors, and "file may be corrupted" is the
        // wrong advice for an out-of-memory failure.
        Some(
            "llama-server ran out of memory loading the model. \
            Try a smaller model. You can also lower Context Size in \
            Settings → Data → AI Models → Advanced, or set Graphics Card Use to 0 there \
            (much slower).",
        )
    } else if crate::llm::engine_error::tail_indicates_unsupported_model(output_tail) {
        // Checked before the generic load-failure arm, and worth the
        // separation: this is an intact file the engine structurally cannot
        // read, so "try downloading again" would cost the download twice.
        Some(
            "This model needs a newer AI engine than the app includes. \
            The download is fine — the engine recognises the model family but \
            expects a different internal layout, so no other size of the same \
            model will work either. Choose a different model.",
        )
    } else if lower.contains("failed to load model") || lower.contains("error loading model") {
        // Only llama.cpp's own failure lines. A bare `llama_model_load` also
        // matches the `llama_model_loader:` lines every healthy load prints,
        // so a load that was killed half-way was told its file was corrupt.
        Some(
            "llama-server couldn't load the model file. \
            The file may be corrupted, an unsupported quantization, or for a different \
            llama.cpp version. Try deleting it from the Model Manager and downloading again.",
        )
    } else if lower.contains("unknown model architecture")
        || lower.contains("unknown architecture")
    {
        Some(
            "This model uses an architecture that the bundled llama.cpp doesn't recognise. \
            Pick a different model, or update Agentic Story to a newer build.",
        )
    } else if lower.contains("error: invalid argument")
        || lower.contains("error while handling argument")
    {
        Some(
            "llama-server rejected its launch arguments. This is a bug in Agentic Story — \
            please report the stderr output below.",
        )
    } else {
        None
    };

    // A fatal signal says only *how* the process died, never why, so these are
    // the last resort rather than the first check. A failure to resolve a dylib
    // aborts with SIGABRT, and reading that as "needs more RAM" sends someone
    // to shrink their model and close apps over a broken install — the tail
    // said `dyld: Library not loaded` all along. Same for an abort whose tail
    // carries plain OOM or unsupported-model evidence: the evidence wins.
    #[cfg(unix)]
    let signal_hint = {
        use std::os::unix::process::ExitStatusExt;
        match status.signal() {
            Some(6) => Some(
                "llama-server aborted on startup. If the model is a large one this is \
                usually memory: try a smaller model. You can also lower Context Size \
                in Settings → Data → AI Models → Advanced, or set Graphics Card Use to 0 \
                there (much slower).",
            ),
            Some(11) => Some(
                "llama-server crashed on startup (segfault). \
                The model file may be corrupted — try deleting it and downloading again.",
            ),
            _ => None,
        }
    };
    #[cfg(not(unix))]
    let signal_hint: Option<&str> = None;

    let exit_label = match status.code() {
        Some(code) => format!("exit code {}", code),
        None => format!("{}", status),
    };

    match hint.or(signal_hint) {
        Some(h) => format!("{} (llama-server {})", h, exit_label),
        None => format!(
            "llama-server failed to start ({}). The model couldn't be loaded.",
            exit_label
        ),
    }
}

/// One observation of `GET /health` during startup.
///
/// Readiness is decided by HTTP status code, never by parsing the body: the
/// 503 "Loading model" body is an error envelope, not a `HealthResponse`.
/// (Readiness used to be inferred from log-line text, which silently broke
/// when llama.cpp renamed its startup line between b9113 and b10173 — the
/// health endpoint is the stable contract.)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HealthProbe {
    /// HTTP 200 — model loaded, server ready.
    Ready,
    /// Any other HTTP response (503 while loading) — listener up, still loading.
    Loading,
    /// No HTTP response yet (connection refused / probe timeout).
    NoResponse,
}

async fn probe_health(client: &reqwest::Client, port: u16) -> HealthProbe {
    let url = format!("http://127.0.0.1:{}/health", port);
    match client.get(&url).send().await {
        Ok(resp) if resp.status() == reqwest::StatusCode::OK => HealthProbe::Ready,
        Ok(_) => HealthProbe::Loading,
        Err(_) => HealthProbe::NoResponse,
    }
}

/// What the startup wait loop should do after a health probe.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ReadinessStep {
    Continue,
    Ready,
    Loading,
}

/// Report the first loading response; silence has no deadline.
struct ReadinessTracker {
    /// Latched on the first HTTP response of any status.
    connected: bool,
}

impl ReadinessTracker {
    fn new() -> Self {
        Self { connected: false }
    }

    fn assess(&mut self, probe: HealthProbe) -> ReadinessStep {
        match probe {
            HealthProbe::Ready => return ReadinessStep::Ready,
            HealthProbe::Loading if !self.connected => {
                self.connected = true;
                return ReadinessStep::Loading;
            }
            HealthProbe::Loading => {}
            HealthProbe::NoResponse => {}
        }
        ReadinessStep::Continue
    }
}

/// Where the llama-server process this manager launched stands.
///
/// A process that died on its own and one the app stopped both leave no
/// running child, so "there is no child" cannot tell a crash from a stop.
/// The state can: only `Exited` is an exit nobody asked for.
enum ProcessState {
    NotStarted,
    Running(Child),
    /// The process ended without the app stopping it.
    Exited(std::process::ExitStatus),
    /// The app ended it (`stop` / `abort`).
    Stopped,
}

/// The launched process and how it ended. Every stop goes through
/// [`EngineProcess::take_for_stop`], which records the intent before the
/// process is signalled, so a deliberate stop can never be read as an exit.
struct EngineProcess(Mutex<ProcessState>);

impl EngineProcess {
    fn new() -> Self {
        Self(Mutex::new(ProcessState::NotStarted))
    }

    async fn adopt(&self, child: Child) {
        *self.0.lock().await = ProcessState::Running(child);
    }

    async fn is_running(&self) -> bool {
        matches!(*self.0.lock().await, ProcessState::Running(_))
    }

    /// Look at the process once. `Some` when it ended on its own, now or at
    /// an earlier look; `None` while it runs, before launch and after a
    /// deliberate stop.
    async fn poll(&self) -> std::io::Result<Option<std::process::ExitStatus>> {
        let mut state = self.0.lock().await;
        let observed = match &mut *state {
            ProcessState::Running(child) => child.try_wait()?,
            ProcessState::Exited(status) => return Ok(Some(*status)),
            ProcessState::NotStarted | ProcessState::Stopped => return Ok(None),
        };
        if let Some(status) = observed {
            *state = ProcessState::Exited(status);
        }
        Ok(observed)
    }

    /// Like [`poll`](Self::poll), but keeps looking for up to `grace` while
    /// the process still runs.
    async fn exit_within(&self, grace: Duration) -> Option<std::process::ExitStatus> {
        let deadline = std::time::Instant::now() + grace;
        loop {
            if let Some(status) = self.poll().await.ok().flatten() {
                return Some(status);
            }
            if !self.is_running().await || std::time::Instant::now() >= deadline {
                return None;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }

    /// Hand over the running child for a deliberate stop. An exit that was
    /// already observed stays recorded: stopping a dead process does not
    /// change how it died.
    async fn take_for_stop(&self) -> Option<Child> {
        Self::take_running(&mut *self.0.lock().await)
    }

    fn take_running(state: &mut ProcessState) -> Option<Child> {
        match std::mem::replace(state, ProcessState::Stopped) {
            ProcessState::Running(child) => Some(child),
            ProcessState::Exited(status) => {
                *state = ProcessState::Exited(status);
                None
            }
            ProcessState::NotStarted | ProcessState::Stopped => None,
        }
    }

    /// End the process without asking it first and without waiting for it
    /// (app exit). False when the state is in use right now and nothing was
    /// done.
    fn kill_now(&self) -> bool {
        let Ok(mut state) = self.0.try_lock() else {
            return false;
        };
        if let Some(mut child) = Self::take_running(&mut state) {
            let _ = child.start_kill();
        }
        true
    }

    /// Stop the process: ask first (SIGTERM on Unix, up to 5 seconds), then
    /// kill.
    async fn stop(&self) {
        let Some(mut child) = self.take_for_stop().await else {
            return;
        };
        log::info!("Stopping llama-server...");

        #[cfg(unix)]
        {
            use nix::sys::signal::{kill, Signal};
            use nix::unistd::Pid;

            if let Some(pid) = child.id() {
                let _ = kill(Pid::from_raw(pid as i32), Signal::SIGTERM);

                for _ in 0..50 {
                    match child.try_wait() {
                        Ok(Some(_)) => {
                            log::info!("llama-server stopped gracefully");
                            break;
                        }
                        Ok(None) => {
                            tokio::time::sleep(Duration::from_millis(100)).await;
                        }
                        Err(_) => break,
                    }
                }
            }
        }

        if child.try_wait().map(|s| s.is_none()).unwrap_or(false) {
            let _ = child.kill().await;
            log::info!("llama-server force killed");
        }
    }
}

/// Manages a llama-server subprocess
pub struct LlamaServer {
    /// Server configuration
    config: ServerConfig,
    /// The launched process, and whether it ended on its own or was stopped.
    process: EngineProcess,
    /// Current status
    status: Arc<RwLock<ServerStatus>>,
    /// Actual port the server is running on
    actual_port: Arc<RwLock<Option<u16>>>,
    /// Recent llama-server diagnostics (both streams). Kept after readiness so
    /// inference-time Metal/allocation errors can be surfaced, not only
    /// startup failures.
    output_tail: OutputTail,
    /// Accumulates llama.cpp's allocation report while the process runs.
    footprint: Arc<std::sync::Mutex<FootprintCollector>>,
    /// Largest prompt each slot has had to process.
    prompt_sizes: Arc<std::sync::Mutex<PromptSizeObserver>>,
    /// Whether speculative decoding engaged, gathered as output streams.
    speculation: Arc<std::sync::Mutex<SpeculationWatcher>>,
}

impl LlamaServer {
    /// Create a new server manager with the given configuration
    pub fn new(config: ServerConfig) -> Self {
        Self {
            config,
            process: EngineProcess::new(),
            status: Arc::new(RwLock::new(ServerStatus::default())),
            actual_port: Arc::new(RwLock::new(None)),
            output_tail: OutputTail::new(),
            footprint: Arc::new(std::sync::Mutex::new(FootprintCollector::new())),
            prompt_sizes: Arc::new(std::sync::Mutex::new(PromptSizeObserver::new())),
            speculation: Arc::new(std::sync::Mutex::new(SpeculationWatcher::new())),
        }
    }

    /// The configuration this server was started with (slot planning reads
    /// n_parallel/ctx_size from here).
    pub fn config(&self) -> &ServerConfig {
        &self.config
    }

    /// Last bounded set of lines llama-server printed (stdout + stderr).
    pub async fn output_tail(&self) -> String {
        self.output_tail.snapshot().await
    }

    /// Whether speculative decoding actually took effect on this server.
    ///
    /// Must be asked rather than assumed: llama-server can decline a draft
    /// head and keep serving at normal speed, so passing the flags is not
    /// evidence that they did anything.
    pub async fn speculation_status(&self) -> SpeculationStatus {
        let requested = self.config.draft.is_some() && self.config.mmproj_path.is_none();
        self.speculation
            .lock()
            .map(|watcher| watcher.status(requested))
            .unwrap_or(SpeculationStatus::Unknown)
    }

    /// What this load actually allocated, as llama-server reported it.
    ///
    /// Incomplete until the model has finished loading, and incomplete
    /// forever if the log format moved — callers must check
    /// [`MeasuredFootprint::complete`] before trusting it.
    pub fn measured_footprint(&self) -> MeasuredFootprint {
        self.footprint
            .lock()
            .map(|collector| collector.snapshot())
            .unwrap_or_default()
    }

    /// Largest prompt each slot has processed since this server started.
    ///
    /// Evidence for whether the configured context is the right size: slots
    /// 3+ are one character each, so a peak here is what that character's
    /// persona plus its share of the transcript actually costs.
    pub fn prompt_peaks(&self) -> Vec<SlotPromptPeak> {
        self.prompt_sizes
            .lock()
            .map(|observer| observer.peaks())
            .unwrap_or_default()
    }

    /// Build command-line arguments for llama-server
    fn build_args(&self, port: u16) -> Vec<String> {
        let mut args = vec![];

        // Model path (required)
        args.push("--model".to_string());
        args.push(self.config.model_path.display().to_string());

        // Port
        args.push("--port".to_string());
        args.push(port.to_string());

        // Host - bind to localhost only for security
        args.push("--host".to_string());
        args.push("127.0.0.1".to_string());

        // GPU layers
        if let Some(ngl) = self.config.n_gpu_layers {
            args.push("--n-gpu-layers".to_string());
            args.push(ngl.to_string());
        }

        // Context size
        args.push("--ctx-size".to_string());
        args.push(self.config.ctx_size.to_string());

        // Keep prompt/compute working buffers bounded. The old launcher's
        // obsolete --embeddings flag silently forced both values to 512; make
        // that memory behavior explicit now that chat models run in chat mode.
        args.push("--batch-size".to_string());
        args.push(LLAMA_BATCH_SIZE.to_string());
        args.push("--ubatch-size".to_string());
        args.push(LLAMA_BATCH_SIZE.to_string());

        // Parallel slots
        args.push("--parallel".to_string());
        args.push(self.config.n_parallel.to_string());

        // We pin prompt families to stable slot IDs in the app:
        // slot 0 = scratch / future infrastructure work,
        // slot 1 = memory query and short one-shot helpers,
        // slot 2 = memory compaction,
        // slot 3 = dialogue / character generation.
        //
        // The idle-slot eviction policy (`--clear-idle`, renamed
        // `--cache-idle-slots` by b11721) is gated on BOTH `--kv-unified` and a
        // non-zero `--cache-ram`; passing `--no-kv-unified` + `--cache-ram 0`
        // disables it implicitly, so no version-specific opt-out flag is needed.
        args.push("--no-kv-unified".to_string());
        args.push("--cache-ram".to_string());
        args.push("0".to_string());

        // Continuous batching
        if self.config.cont_batching {
            args.push("--cont-batching".to_string());
        }

        // Let llama.cpp fit an unspecified GPU-layer count to the available
        // device memory. An explicit setting (including 0 for CPU-only) is
        // preserved by llama.cpp's fitter.
        args.push("--fit".to_string());
        args.push("on".to_string());
        if let Some(mib) = self.config.fit_target_mib {
            args.push("--fit-target".to_string());
            args.push(mib.to_string());
        }

        // Enable cross-request KV cache reuse within each slot.
        // Without this, cache_prompt in per-request JSON is ignored.
        args.push("--cache-prompt".to_string());

        // KV cache slot persistence (enables save/restore across sessions)
        if let Some(ref path) = self.config.slot_save_path {
            args.push("--slot-save-path".to_string());
            args.push(path.display().to_string());
        }

        // Multimodal projector for VLM mode
        if let Some(ref path) = self.config.mmproj_path {
            args.push("--mmproj".to_string());
            args.push(path.display().to_string());
            if let Some(n) = self.config.image_tokens {
                args.push("--image-min-tokens".to_string());
                args.push(n.to_string());
                args.push("--image-max-tokens".to_string());
                args.push(n.to_string());
            }
        }

        // Speculative decoding. Skipped whenever a projector is loaded:
        // llama-server force-disables speculation under multimodal ("speculative
        // decoding is not supported by multimodal, it will be disabled"), so
        // emitting the flags there would only produce a startup warning.
        //
        // `--spec-draft-ngl` is deliberately left at its `auto` default, which
        // lets llama.cpp's fitter place the head — the same policy the main
        // model uses when `n_gpu_layers` is None.
        if let (Some(draft), None) = (&self.config.draft, &self.config.mmproj_path) {
            args.push("--spec-type".to_string());
            args.push(draft.spec_type.clone());
            args.push("--spec-draft-model".to_string());
            args.push(draft.model_path.display().to_string());
            args.push("--spec-draft-n-max".to_string());
            args.push(draft.n_max.to_string());
        }

        // Disable model-level thinking/reasoning (e.g., Gemma 4 thinking mode).
        // When enabled, reasoning tokens go to `reasoning_content` which is
        // incompatible with GBNF grammar / response_format (llama.cpp #20345).
        // Until llama.cpp can apply grammar only to the content channel,
        // thinking must be disabled at the server level.
        args.push("--reasoning".to_string());
        args.push("off".to_string());

        // Verbosity 4 is what makes llama.cpp print its allocation report
        // (`model buffer size`, `KV buffer size`, `compute buffer size`). At
        // the default level it prints none of them — a launch is ~15 lines —
        // and without those numbers every fit verdict stays an estimate built
        // on a hand-picked overhead constant. The per-layer chatter that comes
        // with this level is dropped by the log pump, so the log file and the
        // error tail stay about as small as before.
        args.push("-lv".to_string());
        args.push(LLAMA_LOG_VERBOSITY.to_string());

        args
    }

    /// Find an available port
    async fn find_available_port() -> Result<u16, String> {
        // Try to bind to port 0, which lets the OS assign an available port
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Failed to find available port: {}", e))?;

        let port = listener
            .local_addr()
            .map_err(|e| format!("Failed to get local address: {}", e))?
            .port();

        // Drop the listener to free the port
        drop(listener);

        Ok(port)
    }

    /// Start the llama-server process
    pub async fn start_with_progress(&self, progress: &(dyn Fn(&str) + Sync)) -> Result<(), String> {
        if self.process.is_running().await {
            return Err("Server is already running".to_string());
        }

        // Validate binary path
        if !self.config.binary_path.exists() {
            return Err(format!(
                "llama-server binary not found: {}",
                self.config.binary_path.display()
            ));
        }

        // Validate model path
        if !self.config.model_path.exists() {
            return Err(format!(
                "Model file not found: {}",
                self.config.model_path.display()
            ));
        }

        self.output_tail.clear().await;

        // Determine port
        let port = if self.config.port == 0 {
            Self::find_available_port().await?
        } else {
            self.config.port
        };

        // Build arguments
        let args = self.build_args(port);

        log::info!(
            "Starting llama-server: {} {}",
            self.config.binary_path.display(),
            args.join(" ")
        );

        // Persistent engine log: rotate the previous launch aside and start
        // fresh. A logging failure must never block a model load.
        let log_path = crate::fs::get_paths().logs_dir().join("llama-server.log");
        rotate(&log_path);
        let child_log = match ChildLogWriter::create(&log_path) {
            Ok(writer) => writer,
            Err(e) => {
                log::warn!(
                    "Could not open {} ({}) — llama-server output will not be persisted",
                    log_path.display(),
                    e
                );
                ChildLogWriter::disabled()
            }
        };
        child_log.header(&self.config.binary_path, &args);

        self.start_logged_process(port, &args, &log_path, child_log, progress)
            .await
    }

    /// Preserve app-generated failures even if the child never prints a byte.
    async fn start_logged_process(
        &self,
        port: u16,
        args: &[String],
        log_path: &Path,
        child_log: ChildLogWriter,
        progress: &(dyn Fn(&str) + Sync),
    ) -> Result<(), String> {
        let result = self.spawn_and_wait(port, args, child_log.clone(), progress).await;
        result.map_err(|error| {
            child_log.line("app", &format!("Startup failed: {error}"));
            log::error!("llama-server startup failed: {error}");
            format!("{error}\n\nFull log: {}", log_path.display())
        })
    }

    async fn spawn_and_wait(
        &self,
        port: u16,
        args: &[String],
        child_log: ChildLogWriter,
        progress: &(dyn Fn(&str) + Sync),
    ) -> Result<(), String> {
        // Spawn the process. User overrides keep dylibs beside the sidecar;
        // release bundles use llama-server's pre-signing Frameworks RPATH.
        let mut command = Command::new(&self.config.binary_path);
        command
            .args(args)
            .env("LLAMA_SERVER_SLOTS_DEBUG", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        crate::proc::hide_window_tokio(&mut command);

        // The source-tree sidecar keeps its shared libraries in a sibling
        // `dylibs-<triple>/` directory, which the binary's own `@loader_path`
        // rpath does not reach — so a dev run would die on a dyld error before
        // printing anything. Neither of the other two layouts needs this: a
        // user override in `models/` puts the libraries beside the binary, and
        // a release bundle resolves them through the Frameworks rpath added at
        // build time. Setting the variable only when such a directory actually
        // exists keeps both of those untouched.
        if let Some(lib_dir) =
            crate::commands::llm_commands::llama_server_library_dir(&self.config.binary_path)
        {
            let var = if cfg!(target_os = "macos") { "DYLD_LIBRARY_PATH" } else { "LD_LIBRARY_PATH" };
            let value = match std::env::var_os(var) {
                Some(existing) if !existing.is_empty() => {
                    let sep = if cfg!(windows) { ";" } else { ":" };
                    format!("{}{sep}{}", lib_dir.display(), existing.to_string_lossy())
                }
                _ => lib_dir.display().to_string(),
            };
            log::debug!("llama-server library path: {value}");
            command.env(var, value);
        }
        let mut child = command
            .spawn()
            .map_err(|e| format!("Failed to spawn llama-server: {}", e))?;

        // Write PID file for crash recovery
        if let Some(pid) = child.id() {
            write_pid_file(pid);
        }

        // Set up stdout/stderr readers
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to capture stdout".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Failed to capture stderr".to_string())?;

        // Pump both streams for the lifetime of the process: every line goes
        // to the persistent engine log and the in-memory tail. Readiness is
        // NOT inferred from log text — llama.cpp renamed its startup line
        // between b9113 and b10173, which silently broke string matching; the
        // /health poll below is the stable contract.
        // The stderr observer accumulates llama.cpp's allocation report as it
        // streams: those lines are what turn a fit *estimate* into a measured
        // fact, and they scroll out of the bounded tail long before anyone
        // could scan for them.
        let footprint = self.footprint.clone();
        let prompt_sizes = self.prompt_sizes.clone();
        let speculation = self.speculation.clone();
        tokio::spawn(pump_child_stream(
            stdout,
            "stdout",
            self.output_tail.clone(),
            child_log.clone(),
            |_| {},
        ));
        tokio::spawn(pump_child_stream(
            stderr,
            "stderr",
            self.output_tail.clone(),
            child_log,
            move |line| {
                if let Ok(mut collector) = footprint.lock() {
                    collector.observe(line);
                }
                if let Ok(mut prompts) = prompt_sizes.lock() {
                    prompts.observe(line);
                }
                if let Ok(mut spec) = speculation.lock() {
                    spec.observe(line);
                }
                // Which llama.cpp is really running — the bundled sidecar can
                // be shadowed by a models/llama-server override, and every
                // recorded verdict is scoped to the engine that produced it.
                if let Some(build) = crate::llm::history::parse_build_info(line) {
                    crate::llm::history::set_running_llama_version(&build);
                }
                // Metal's own allocation ceiling, which the memory budget
                // prefers over a guessed fraction of installed memory.
                crate::llm::hardware::working_set::observe(line);
            },
        ));

        self.process.adopt(child).await;

        // Update port
        {
            let mut port_lock = self.actual_port.write().await;
            *port_lock = Some(port);
        }

        // Wait for readiness by polling GET /health: 200 = ready, 503 = still
        // loading, no response = listener not up yet. Process death is checked
        // every tick so a crash surfaces immediately with its output tail.
        let probe_client = reqwest::Client::builder()
            // llama-server is always local. Avoid macOS system-proxy lookup
            // failures and never route requests through a configured proxy.
            .no_proxy()
            .timeout(PROBE_TIMEOUT)
            .build()
            .map_err(|e| format!("Failed to create health-probe client: {}", e))?;

        let start = std::time::Instant::now();
        let mut tracker = ReadinessTracker::new();
        let mut ticker = tokio::time::interval(PROBE_INTERVAL);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

        loop {
            ticker.tick().await;

            // Death check first: a crashed server must report its exit status
            // and output, not a probe failure.
            self.check_process().await?;

            let probe = probe_health(&probe_client, port).await;
            match tracker.assess(probe) {
                ReadinessStep::Continue => {}
                ReadinessStep::Loading => progress("loading"),
                ReadinessStep::Ready => {
                    progress("verifying");
                    log::info!(
                        "llama-server is ready on port {} ({:.1}s)",
                        port,
                        start.elapsed().as_secs_f32()
                    );
                    break;
                }
            }
        }

        // Update status
        {
            let mut status = self.status.write().await;
            status.running = true;
            status.port = Some(port);
            status.model_path = Some(self.config.model_path.display().to_string());
            status.model_name = self
                .config
                .model_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string());
            status.ready = true;
        }

        Ok(())
    }

    async fn check_process(&self) -> Result<(), String> {
        match self.process.poll().await {
            Ok(Some(status)) => {
                Err(humanize_llama_exit(status, &self.output_tail.snapshot().await))
            }
            Ok(None) if self.process.is_running().await => Ok(()),
            Ok(None) => Err("Process terminated unexpectedly".into()),
            Err(e) => Err(format!("Error checking process status: {e}")),
        }
    }

    /// Keep crash detection live while verification's HTTP request is pending.
    pub async fn wait_for_exit(&self) -> String {
        loop {
            if let Err(error) = self.check_process().await { return error; }
            tokio::time::sleep(PROBE_INTERVAL).await;
        }
    }

    /// The exit status when llama-server ended without the app stopping it.
    ///
    /// This is how a caller tells a crash from everything else: `None` while
    /// the process runs, and `None` after `stop` or `abort`. Ask this instead
    /// of reading an error message.
    pub async fn unexpected_exit(&self) -> Option<std::process::ExitStatus> {
        self.process.exit_within(Duration::ZERO).await
    }

    /// [`unexpected_exit`](Self::unexpected_exit) for a request that just
    /// failed. A dying process closes its sockets a moment before the system
    /// reports its exit, so the first look can still find it running; this
    /// keeps looking for up to `grace`.
    pub async fn unexpected_exit_within(&self, grace: Duration) -> Option<std::process::ExitStatus> {
        self.process.exit_within(grace).await
    }

    // Only the Unix tests spawn a stand-in process to adopt.
    #[cfg(all(test, unix))]
    pub(crate) async fn adopt_for_test(&self, child: Child) {
        self.process.adopt(child).await;
    }

    pub async fn abort(&self) -> Result<(), String> {
        if let Some(mut child) = self.process.take_for_stop().await {
            child.kill().await.map_err(|e| format!("Failed to stop engine: {e}"))?;
        }
        Ok(())
    }

    /// App exit: kill llama-server and return without waiting for it.
    ///
    /// `stop` asks first and gives the process up to 5 seconds, which is
    /// right when another engine is about to need the memory. At exit
    /// nothing comes after, and the app must not stay open for it: the
    /// system reclaims the process either way.
    pub fn kill_now(&self) {
        if self.process.kill_now() {
            remove_pid_file();
        }
    }

    /// Stop the llama-server process gracefully
    pub async fn stop(&self) -> Result<(), String> {
        self.process.stop().await;

        // Clean up PID file
        remove_pid_file();

        // Update status
        {
            let mut status = self.status.write().await;
            *status = ServerStatus::default();
        }

        // Clear port
        {
            let mut port_lock = self.actual_port.write().await;
            *port_lock = None;
        }

        Ok(())
    }

    /// Get the current server status
    pub async fn get_status(&self) -> ServerStatus {
        self.status.read().await.clone()
    }

    /// Get the port the server is running on
    pub async fn get_port(&self) -> Option<u16> {
        *self.actual_port.read().await
    }

    /// Check server health via HTTP
    pub async fn health_check(&self) -> Result<HealthResponse, String> {
        let port = self
            .get_port()
            .await
            .ok_or_else(|| "Server not running".to_string())?;

        let url = format!("http://127.0.0.1:{}/health", port);

        let client = reqwest::Client::builder()
            // Local server — same no-proxy rationale as the startup probe.
            .no_proxy()
            .build()
            .map_err(|e| format!("Failed to create HTTP client: {}", e))?;
        let response = client
            .get(&url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .map_err(|e| format!("Health check failed: {}", e))?;

        if !response.status().is_success() {
            return Err(format!("Health check returned: {}", response.status()));
        }

        let health: HealthResponse = response
            .json()
            .await
            .map_err(|e| format!("Failed to parse health response: {}", e))?;

        // Update ready status
        {
            let mut status = self.status.write().await;
            status.ready = health.is_ready();
        }

        Ok(health)
    }
}

impl Drop for LlamaServer {
    fn drop(&mut self) {
        // Note: kill_on_drop is set on the child process, so it will be killed
        // when dropped. This is a synchronous fallback.
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_args() {
        let config = ServerConfig {
            binary_path: PathBuf::from("/usr/bin/llama-server"),
            model_path: PathBuf::from("/models/test.gguf"),
            port: 8080,
            n_gpu_layers: Some(32),
            ctx_size: 4096,
            n_parallel: 2,
            cont_batching: true,
            slot_save_path: None,
            mmproj_path: None,
            image_tokens: None,
            draft: None,
            fit_target_mib: None,
        };

        // The fitter's margin is llama.cpp's own unless the developer knob
        // asks for another.
        let with_target = LlamaServer::new(ServerConfig {
            fit_target_mib: Some(46907),
            ..config.clone()
        });
        assert!(with_target
            .build_args(8080)
            .windows(2)
            .any(|pair| pair == ["--fit-target", "46907"]));

        let server = LlamaServer::new(config);
        let args = server.build_args(8080);

        assert!(!args.contains(&"--fit-target".to_string()));
        assert!(args.contains(&"--model".to_string()));
        assert!(args.contains(&"/models/test.gguf".to_string()));
        assert!(args.contains(&"--port".to_string()));
        assert!(args.contains(&"8080".to_string()));
        assert!(args.contains(&"--n-gpu-layers".to_string()));
        assert!(args.contains(&"32".to_string()));
        assert!(args.contains(&"--ctx-size".to_string()));
        assert!(args.contains(&"4096".to_string()));
        assert!(args.windows(2).any(|pair| pair == ["--batch-size", "512"]));
        assert!(args.windows(2).any(|pair| pair == ["--ubatch-size", "512"]));
        assert!(args.windows(2).any(|pair| pair == ["--fit", "on"]));
        assert!(args.contains(&"--no-kv-unified".to_string()));
        assert!(!args.contains(&"--no-clear-idle".to_string()));
        assert!(args.contains(&"--cache-ram".to_string()));
        assert!(args.contains(&"0".to_string()));
        assert!(args.contains(&"--cont-batching".to_string()));
        assert!(!args.contains(&"--embeddings".to_string()));
        assert!(!args.contains(&"--pooling".to_string()));
        // No draft configured — speculation flags must be absent entirely.
        assert!(!args.contains(&"--spec-type".to_string()));
        assert!(!args.contains(&"--spec-draft-model".to_string()));
    }

    fn config_with_draft(mmproj: Option<PathBuf>) -> ServerConfig {
        ServerConfig {
            binary_path: PathBuf::from("/usr/bin/llama-server"),
            model_path: PathBuf::from("/models/gemma-4-12b-it-Q8_0.gguf"),
            mmproj_path: mmproj,
            draft: Some(DraftConfig {
                model_path: PathBuf::from("/models/mtp-gemma-4-12b-it.gguf"),
                spec_type: SPEC_TYPE_MTP.to_string(),
                n_max: DEFAULT_DRAFT_N_MAX,
            }),
            ..ServerConfig::default()
        }
    }

    #[test]
    fn draft_config_emits_speculation_flags() {
        let args = LlamaServer::new(config_with_draft(None)).build_args(8080);

        assert!(args
            .windows(2)
            .any(|pair| pair == ["--spec-type", SPEC_TYPE_MTP]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--spec-draft-model", "/models/mtp-gemma-4-12b-it.gguf"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--spec-draft-n-max", &DEFAULT_DRAFT_N_MAX.to_string()]));
        // The draft head is placed by llama.cpp's fitter, same as the main model.
        assert!(!args.contains(&"--spec-draft-ngl".to_string()));
    }

    /// llama-server force-disables speculation under multimodal, so emitting
    /// the flags alongside `--mmproj` would only produce a startup warning.
    #[test]
    fn projector_suppresses_speculation_flags() {
        let args =
            LlamaServer::new(config_with_draft(Some(PathBuf::from("/models/mmproj.gguf"))))
                .build_args(8080);

        assert!(args.contains(&"--mmproj".to_string()));
        assert!(!args.contains(&"--spec-type".to_string()));
        assert!(!args.contains(&"--spec-draft-model".to_string()));
        // No image budget asked for ⇒ the model's own default.
        assert!(!args.contains(&"--image-min-tokens".to_string()));
    }

    #[test]
    fn image_tokens_follow_the_projector() {
        let mut config = config_with_draft(Some(PathBuf::from("/models/mmproj.gguf")));
        config.image_tokens = Some(560);
        let args = LlamaServer::new(config).build_args(8080);
        assert!(args.windows(2).any(|p| p == ["--image-min-tokens", "560"]));
        assert!(args.windows(2).any(|p| p == ["--image-max-tokens", "560"]));

        // Without a projector the budget is meaningless and not emitted.
        let mut config = config_with_draft(None);
        config.image_tokens = Some(560);
        let args = LlamaServer::new(config).build_args(8080);
        assert!(!args.contains(&"--image-min-tokens".to_string()));
    }

    #[test]
    fn test_default_config() {
        let config = ServerConfig::default();
        assert_eq!(config.port, 0);
        assert_eq!(config.ctx_size, 4096);
        assert_eq!(config.n_parallel, 1);
        assert!(config.cont_batching);
        assert!(config.mmproj_path.is_none());
        assert!(config.draft.is_none());
    }

    // ── Did speculation actually engage? ─────────────────────────────────
    //
    // Tails are the real llama-server line shapes: one
    // `speculative decoding context initialized` per slot on success, and a
    // distinct refusal line when the context cannot support drafting.

    /// Verbatim from a real b10173 run on Metal: a 12B model with its MTP
    /// head, launched with the app's own argument set. Speculation was
    /// confirmed working (1.92x decode speedup, 100% draft acceptance), so
    /// every line here belongs to a HEALTHY launch — including the two
    /// warnings, which is the point of the fixture.
    const B10173_ACTIVE_TAIL: &str = "\
0.00.524.351 E llama_init_from_model: failed to initialize the context: Gemma4Assistant requires ctx_other to be set (this warning is normal during memory fitting)
0.00.568.316 W srv    load_model: [spec] failed to measure draft model memory: failed to create llama_context from model
0.08.258.839 I common_speculative_init_result: loading draft model 'models/mtp-gemma-4-12b-it.gguf'
0.09.093.360 I srv    load_model: initializing, n_slots = 7, n_ctx_slot = 8192, kv_unified = 'false'
0.09.229.204 I srv  llama_server: listening on http://127.0.0.1:18099";

    /// The b10173 build announces the draft model but never logs a per-slot
    /// "context initialized" line — matching only that newer-build wording
    /// would report a working setup as `Unknown`. Kept as the external-draft
    /// fixture: that wording is unchanged at b10948, and a user-supplied
    /// `models/llama-server` may be any build.
    #[test]
    fn b10173_launch_reads_as_active() {
        assert_eq!(
            classify_speculation(B10173_ACTIVE_TAIL, true),
            SpeculationStatus::Active
        );
    }

    /// Verbatim from a real b10948 launch: Qwen3.8-27B with `--spec-type
    /// draft-mtp` and no `--spec-draft-model`, drafting from the MTP/nextn
    /// layer inside the model itself.
    const B10948_BUILTIN_MTP_TAIL: &str = "\
0.04.110.235 I common_speculative_init_result: creating MTP draft context against the target model 'models/Qwen3.8-27B-UD-Q6_K_XL.gguf'
0.04.309.151 I spec common_specu: adding speculative implementation 'draft-mtp'
0.04.394.575 I srv    load_model: speculative decoding context initialized
0.09.184.630 I slot print_timing: id  3 | task 0 | draft acceptance = 0.87500 (   14 accepted /    16 generated), mean len =  4.50";

    /// Verbatim from a real b11721 launch (the 2026-10-18 bump): Qwen3.8-27B
    /// with `--spec-type draft-mtp --spec-draft-model <the same file>`, the
    /// exact flag set `build_args` emits. Only the model path is shortened.
    /// All three active markers survived the bump.
    const B11721_MTP_TAIL: &str = "\
0.03.632.269 I common_speculative_init_result: loading draft model 'models/Qwen3.8-27B-UD-Q5_K_XL.gguf'
0.05.096.699 I spec common_specu: adding speculative implementation 'draft-mtp'
0.05.255.663 I srv    load_model: speculative decoding context initialized
0.07.795.441 I slot print_timing: id  0 | task 0 | draft acceptance = 0.33333 (   13 accepted /    39 generated), mean len =  2.30";

    /// Verbatim from a real b12242 launch (the 2026-11-10 bump), same model and
    /// flag set. The three active markers survived again; the draft announces
    /// itself with extra `spec common_specu: -` detail lines that match
    /// nothing, as they should.
    const B12242_MTP_TAIL: &str = "\
0.02.604.722 I common_speculative_init_result: loading draft model 'models/Qwen3.8-27B-UD-Q5_K_XL.gguf'
0.03.778.937 I spec common_specu: adding speculative implementation 'draft-mtp'
0.03.778.939 I spec common_specu: - n_max=4, n_min=0, p_min=0.00, n_embd=5120, backend_sampling=1
0.03.778.940 I spec common_specu: - gpu_layers=-1, cache_k=f16, cache_v=f16, ctx_tgt=yes, ctx_dft=yes, devices=[default]
0.03.882.395 I srv    load_model: speculative decoding context initialized
0.07.366.880 I slot print_timing: id  3 | task 0 | draft acceptance = 1.00000 (   95 accepted /    95 generated), mean len =  4.96";

    /// Verbatim from a dev run against `target/debug/llama-server`, the copy
    /// Tauri stages without its dylibs. It aborts, so exit status is SIGABRT.
    #[cfg(unix)]
    const DYLD_ABORT_TAIL: &str = "\
dyld[80906]: Library not loaded: @rpath/libllama-common.0.dylib
  Referenced from: <F17C2C83> /Users/x/src-tauri/target/debug/llama-server
  Reason: tried: '/Users/x/src-tauri/target/debug/libllama-common.0.dylib' (no such file)";

    /// Verbatim from a Windows dev run where `ggml-cpu.dll` wasn't beside the exe.
    #[cfg(windows)]
    #[test]
    fn missing_backend_dlls_are_not_reported_as_a_corrupt_model() {
        use std::os::windows::process::ExitStatusExt;
        let tail = "\
0.00.014.688 E llama_model_load_from_file_impl: no backends are loaded. hint: use ggml_backend_load() or ggml_backend_load_all() to load a backend before calling this function
0.00.014.816 E cmn  common_init_: failed to load model 'C:\\models\\m.gguf'";
        let message = super::humanize_llama_exit(std::process::ExitStatus::from_raw(1), tail);
        assert!(message.contains("backend libraries"), "{message}");
        assert!(!message.contains("corrupted"), "{message}");
    }

    /// The tail is the evidence; the signal is only how the process died.
    /// Reading SIGABRT first told someone with a broken install to buy less
    /// model and close apps, while the stderr said `Library not loaded`.
    #[cfg(unix)]
    #[test]
    fn a_dyld_failure_is_not_reported_as_running_out_of_memory() {
        use std::os::unix::process::ExitStatusExt;
        let aborted = std::process::ExitStatus::from_raw(6);

        let message = super::humanize_llama_exit(aborted, DYLD_ABORT_TAIL);
        assert!(
            message.contains("dynamic librar"),
            "should name the real cause: {message}"
        );
        let lower = message.to_lowercase();
        assert!(!lower.contains("ram"), "{message}");
        assert!(!lower.contains("smaller"), "{message}");
        assert!(!lower.contains("graphics card use"), "{message}");
    }

    /// Verbatim from a healthy b12242 load that was killed from outside
    /// before it finished (live check, 2026-12-02). Every load prints these
    /// lines; they say nothing about the file. The message used to read
    /// "the file may be corrupted … try deleting it and downloading again".
    #[cfg(unix)]
    #[test]
    fn a_load_killed_half_way_is_not_reported_as_a_corrupt_file() {
        use std::os::unix::process::ExitStatusExt;
        let tail = "\
0.00.497.343 I llama_model_loader: loaded meta data with 56 key-value pairs and 720 tensors from /Users/x/models/gemma-4-E4B-it-UD-Q5_K_XL.gguf
0.00.497.367 I llama_model_loader: Dumping metadata keys/values. Note: KV overrides do not apply in this output.
0.00.497.369 I llama_model_loader: - kv   0:                       general.architecture str              = gemma4";
        let killed = std::process::ExitStatus::from_raw(9);

        let message = super::humanize_llama_exit(killed, tail);
        let lower = message.to_lowercase();
        assert!(!lower.contains("corrupt"), "{message}");
        assert!(!lower.contains("downloading again"), "{message}");

        // A load llama.cpp itself gave up on still gets the file advice.
        let failed = "\
llama_model_load: error loading model: tensor 'blk.3.attn_q.weight' data is not within the file bounds
llama_model_load_from_file_impl: failed to load model";
        let message = super::humanize_llama_exit(std::process::ExitStatus::from_raw(1 << 8), failed);
        assert!(message.contains("couldn't load the model file"), "{message}");
    }

    /// With nothing recognisable in the tail, the signal is still the best
    /// available guess and must keep its memory advice.
    #[cfg(unix)]
    #[test]
    fn an_abort_with_no_evidence_still_suggests_memory() {
        use std::os::unix::process::ExitStatusExt;
        let aborted = std::process::ExitStatus::from_raw(6);

        let message = super::humanize_llama_exit(aborted, "some unremarkable output");
        assert!(message.to_lowercase().contains("graphics card use"), "{message}");
    }

    #[test]
    fn b10948_builtin_mtp_launch_reads_as_active() {
        assert_eq!(
            classify_speculation(B10948_BUILTIN_MTP_TAIL, true),
            SpeculationStatus::Active
        );
    }

    #[test]
    fn b11721_mtp_launch_reads_as_active() {
        assert_eq!(
            classify_speculation(B11721_MTP_TAIL, true),
            SpeculationStatus::Active
        );
        // Each marker on its own still proves it, as each line can be the
        // only one inside a bounded tail.
        for line in B11721_MTP_TAIL.lines().filter(|l| !l.contains("adding speculative")) {
            assert_eq!(classify_speculation(line, true), SpeculationStatus::Active, "{line}");
        }
    }

    #[test]
    fn b12242_mtp_launch_reads_as_active() {
        assert_eq!(
            classify_speculation(B12242_MTP_TAIL, true),
            SpeculationStatus::Active
        );
        // Each marker proves it alone; the `- n_max=…` detail lines prove nothing.
        for line in B12242_MTP_TAIL.lines() {
            let expected = if line.contains("common_specu: -") || line.contains("adding speculative") {
                SpeculationStatus::Unknown
            } else {
                SpeculationStatus::Active
            };
            assert_eq!(classify_speculation(line, true), expected, "{line}");
        }
    }

    /// A launch without a draft at b11721 still logs "speculative" lines
    /// (`speculative decoding will use checkpoints`, `no implementations
    /// specified for speculative decoding`); neither may read as a refusal.
    /// Re-captured identical at b12242 (2026-11-10).
    #[test]
    fn b11721_no_draft_chatter_is_not_a_refusal() {
        let tail = "0.18.172.461 I srv    load_model: speculative decoding will use checkpoints\n\
                    0.18.172.593 I spec common_specu: no implementations specified for speculative decoding";
        assert_ne!(classify_speculation(tail, true), SpeculationStatus::Refused);
        assert_ne!(classify_speculation(tail, true), SpeculationStatus::Active);
    }

    /// A model that carries its own MTP layer never loads a second model, so
    /// the "loading draft model" marker never appears. Isolated from the rest
    /// of the tail, the announcement alone must still prove speculation
    /// engaged — otherwise a working built-in-MTP setup reads as `Unknown`
    /// until the first request produces an acceptance line.
    #[test]
    fn the_builtin_mtp_announcement_alone_proves_speculation() {
        let tail = "common_speculative_init_result: creating MTP draft context \
                    against the target model 'models/Qwen3.8-27B-UD-Q6_K_XL.gguf'";
        assert!(!tail.contains("loading draft model"));
        assert_eq!(classify_speculation(tail, true), SpeculationStatus::Active);
    }

    /// Metal cannot instantiate the MTP head standalone during the
    /// memory-fitting pass. It loads fine straight afterwards, so this must
    /// not read as a refusal.
    #[test]
    fn metal_memory_fitting_warning_is_not_a_refusal() {
        let tail = "srv    load_model: [spec] failed to measure draft model memory: \
                    failed to create llama_context from model";
        assert_ne!(
            classify_speculation(tail, true),
            SpeculationStatus::Refused
        );
    }

    /// Per-request acceptance stats also prove speculation ran.
    #[test]
    fn draft_acceptance_line_reads_as_active() {
        let tail = "slot print_timing: id  6 | task 0 | draft acceptance = 1.00000 \
                    (  120 accepted /   120 generated), mean len =  5.00";
        assert_eq!(classify_speculation(tail, true), SpeculationStatus::Active);
    }

    #[test]
    fn speculation_reads_as_active_when_slots_initialize() {
        let tail = "slot         init: id  0 | task -1 | speculative decoding context initialized\n\
                    slot         init: id  1 | task -1 | speculative decoding context initialized";
        assert_eq!(
            classify_speculation(tail, true),
            SpeculationStatus::Active
        );
    }

    /// The evidence must be captured as it streams, not looked for afterwards.
    ///
    /// Raising verbosity to reach the allocation report pushed a draft-enabled
    /// launch to ~450 lines with the speculation announcement 227 lines from
    /// the end — outside the 200-line tail. A watcher that only ever saw a
    /// tail-sized window would report a working setup as `Unknown`, which is
    /// exactly the silent-no-op this detection exists to prevent.
    #[test]
    fn evidence_survives_being_buried_by_later_output() {
        let mut watcher = SpeculationWatcher::new();
        watcher.observe("common_speculative_init_result: loading draft model 'mtp.gguf'");
        for i in 0..500 {
            watcher.observe(&format!("llama_model_loader: - kv {i}: some.key u32 = {i}"));
        }
        assert_eq!(watcher.status(true), SpeculationStatus::Active);
    }

    #[test]
    fn failing_to_load_the_draft_reads_as_refused() {
        let tail = "srv    load_model: failed to load draft model, 'models/mtp-broken.gguf'";
        assert_eq!(
            classify_speculation(tail, true),
            SpeculationStatus::Refused
        );
    }

    #[test]
    fn speculation_reads_as_refused_when_the_context_declines() {
        let tail = "srv    load_model: speculative decoding not supported by this context";
        assert_eq!(
            classify_speculation(tail, true),
            SpeculationStatus::Refused
        );
    }

    /// "context not initialized" must not be mistaken for the success line it
    /// contains a near-copy of.
    #[test]
    fn speculation_reads_as_refused_when_a_slot_fails_to_initialize() {
        let tail = "slot         init: id  0 | speculative decoding context not initialized";
        assert_eq!(
            classify_speculation(tail, true),
            SpeculationStatus::Refused
        );
    }

    /// A run that logs both has fallen back; the pessimistic reading is the
    /// honest one.
    #[test]
    fn refusal_wins_over_a_stray_success_line() {
        let tail = "speculative decoding context initialized\n\
                    speculative decoding not supported by this context";
        assert_eq!(
            classify_speculation(tail, true),
            SpeculationStatus::Refused
        );
    }

    #[test]
    fn speculation_is_unknown_when_the_engine_says_nothing() {
        assert_eq!(
            classify_speculation("main: server is listening", true),
            SpeculationStatus::Unknown
        );
    }

    #[test]
    fn speculation_is_not_requested_without_a_draft() {
        assert_eq!(
            classify_speculation("speculative decoding context initialized", false),
            SpeculationStatus::NotRequested
        );
    }

    #[test]
    fn test_readiness_has_no_silence_or_loading_deadline() {
        let mut tracker = ReadinessTracker::new();
        // More probes than a day of 250 ms polling. Neither silent startup
        // nor a slow model load is a failure; only exit or cancellation ends it.
        for _ in 0..400_000 {
            assert_eq!(tracker.assess(HealthProbe::NoResponse), ReadinessStep::Continue);
        }
        assert_eq!(tracker.assess(HealthProbe::Loading), ReadinessStep::Loading);
        for _ in 0..400_000 {
            assert_eq!(tracker.assess(HealthProbe::Loading), ReadinessStep::Continue);
        }
        assert_eq!(tracker.assess(HealthProbe::Ready), ReadinessStep::Ready);
    }

    #[tokio::test]
    async fn spawn_failure_is_written_even_without_child_output() {
        let dir = tempfile::tempdir().unwrap();
        let log_path = dir.path().join("llama-server.log");
        let child_log = ChildLogWriter::create(&log_path).unwrap();
        let server = LlamaServer::new(ServerConfig {
            binary_path: dir.path().join("missing-llama-server"),
            ..ServerConfig::default()
        });
        child_log.header(&server.config.binary_path, &[]);

        let error = server
            .start_logged_process(1234, &[], &log_path, child_log, &|_| {})
            .await
            .unwrap_err();
        let saved = std::fs::read_to_string(&log_path).unwrap();
        assert!(saved.contains(" app] Startup failed: Failed to spawn llama-server:"));
        assert!(error.contains("Full log:"));
        assert!(error.contains(log_path.to_str().unwrap()));
    }

    /// Serve canned HTTP responses on a real socket: first a 503 loading
    /// envelope (exactly what b10173 returns mid-load), then a 200.
    #[tokio::test]
    async fn test_probe_health_status_codes() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        tokio::spawn(async move {
            let responses = [
                "HTTP/1.1 503 Service Unavailable\r\ncontent-type: application/json\r\ncontent-length: 55\r\n\r\n{\"error\":{\"code\":503,\"message\":\"Loading model\",\"type\":0}}",
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 15\r\n\r\n{\"status\":\"ok\"}",
            ];
            for resp in responses {
                if let Ok((mut sock, _)) = listener.accept().await {
                    let mut buf = [0u8; 1024];
                    let _ = sock.read(&mut buf).await;
                    let _ = sock.write_all(resp.as_bytes()).await;
                    let _ = sock.shutdown().await;
                }
            }
        });

        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();

        assert_eq!(probe_health(&client, port).await, HealthProbe::Loading);
        assert_eq!(probe_health(&client, port).await, HealthProbe::Ready);
    }

    #[tokio::test]
    async fn test_probe_health_no_listener() {
        // Grab a free port, then drop the listener so nothing answers.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();

        assert_eq!(probe_health(&client, port).await, HealthProbe::NoResponse);
    }

    /// The spill, end to end, on the real engine: estimate → launch with the
    /// app's own arguments → measured placement → the verdict the history
    /// then gives. This is the pre-flight for a small card on a big machine,
    /// minus the UI.
    ///
    /// Not part of the gate: it needs the 26B-A4B file, a real llama-server,
    /// and the simulation knobs in the environment —
    ///
    /// ```text
    /// AGENTIC_SIMULATE_BUDGET_KIND=nvidia_dedicated AGENTIC_SIMULATE_BUDGET_GB=7.2 \
    /// AGENTIC_SIMULATE_HOST_GB=32 AGENTIC_FIT_TARGET_MIB=<device free MiB − 6200> \
    /// cargo test --lib simulated_small_card_spills_the_26b -- --ignored --nocapture
    /// ```
    ///
    /// It writes nothing to the run history; the entry it would have written
    /// is built in memory and judged there.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs the 26B-A4B model, llama-server and the AGENTIC_SIMULATE_* knobs"]
    async fn simulated_small_card_spills_the_26b() {
        use crate::llm::measure::Placement;

        // Loaded by itself (the Model Manager): 4 slots, and the dense
        // weights fit beside an f16 KV cache — every layer stays on the card.
        assert_eq!(spill_preflight(4).await, Placement::ExpertSpill);
        // At a story's topology the f16 KV cache no longer leaves room, and
        // llama.cpp moves whole layers off the card. A q8_0 KV cache (the
        // launch rule still to come) is what turns this into an expert spill.
        let at_story_topology = spill_preflight(7).await;
        assert!(
            matches!(at_story_topology, Placement::ExpertSpill | Placement::DenseSpill),
            "{at_story_topology:?}"
        );
    }

    /// One pass of the pre-flight at `n_parallel` slots × 8192; returns the
    /// placement llama.cpp chose.
    async fn spill_preflight(n_parallel: u32) -> crate::llm::measure::Placement {
        use crate::llm::fit::{self, FitBasis, FitInputs, FitVerdict};
        use crate::llm::history::{self, EngineRun, LoadOutcome};
        use crate::llm::measure::Placement;
        use crate::llm::{gguf, hardware, ChatCompletionRequest, ChatMessage, LlamaClient};

        let model = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("models/gemma-4-26B-A4B-it-UD-Q4_K_M.gguf");
        assert!(model.exists(), "{} is not there", model.display());
        let fit_target = hardware::simulated_fit_target_mib().expect("set AGENTIC_FIT_TARGET_MIB");
        let budget = hardware::memory_budget();
        assert_eq!(budget.history_backend(), "simulated_nvidia_dedicated", "set the knobs");

        let per_slot_ctx = 8192u32;
        println!("── {n_parallel} slots × {per_slot_ctx} ──");
        let file_bytes = model.metadata().unwrap().len();
        let geometry = gguf::read_kv_geometry(&model).unwrap();
        let inputs = FitInputs {
            weights_bytes: file_bytes,
            kv_bytes_per_slot: Some(geometry.kv_cache_bytes(per_slot_ctx, LLAMA_BATCH_SIZE)),
            per_slot_ctx,
            n_parallel,
            budget: &budget,
            moe: geometry.is_moe(),
            split: gguf::read_weight_split(&model).ok(),
            layers_pinned: false,
            block_count: Some(geometry.block_count),
            // The kit's launch below passes no draft head.
            draft: None,
        };
        let no_band = history::size_band_in(&[], "none", true);

        // 1. Before any load: the estimate.
        let estimated = fit::assess(&inputs, history::HistoryVerdict::Unknown, &no_band);
        println!(
            "estimate: {:?} ({:?}) — {} MiB on the card, {} MiB in RAM",
            estimated.verdict,
            estimated.basis,
            estimated.device_bytes >> 20,
            estimated.host_bytes >> 20
        );
        assert!(
            matches!(estimated.verdict, FitVerdict::FitsSpill | FitVerdict::TightSpill),
            "{:?}",
            estimated.verdict
        );
        assert_eq!(estimated.basis, FitBasis::Estimated);

        // 2. The load, with the arguments the app builds.
        let server = LlamaServer::new(ServerConfig {
            binary_path: crate::commands::llm_commands::find_llama_server_binary().unwrap(),
            model_path: model.clone(),
            ctx_size: per_slot_ctx * n_parallel,
            n_parallel,
            fit_target_mib: Some(fit_target),
            ..ServerConfig::default()
        });
        let started = std::time::Instant::now();
        server.start_with_progress(&|_| {}).await.expect("llama-server starts");
        let load_seconds = started.elapsed().as_secs_f32();
        let measured = server.measured_footprint();
        println!(
            "load: {load_seconds:.1} s, placement {:?} — {} MiB device, {} MiB host (engine {})",
            measured.placement,
            measured.device_bytes >> 20,
            measured.host_bytes >> 20,
            history::effective_llama_version()
        );

        // 3. A reply on a dialogue slot, timed by the engine itself.
        let port = server.get_port().await.unwrap();
        let reply = LlamaClient::for_verification(port)
            .chat(
                &ChatCompletionRequest::new(vec![ChatMessage::user(
                    "Describe a rainy harbour town at dusk in about 150 words.".to_string(),
                )])
                .with_max_tokens(200)
                .with_slot(3)
                .with_cache_prompt(false),
            )
            .await;
        let tail = server.output_tail().await;
        server.stop().await.ok();
        reply.expect("the spilled model generates");
        let generation = tail
            .lines()
            .filter(|line| line.contains("eval time") && !line.contains("prompt eval"))
            .next_back()
            .unwrap_or("(no timing line in the tail)");
        println!("generation: {}", generation.trim());

        assert!(measured.complete);
        let placement = measured.placement;
        assert_ne!(placement, Placement::Full, "a 26B cannot sit whole on a 7.2 GiB card");
        assert!(measured.device_bytes < budget.usable_bytes);

        // 4. Reopening the model list: the entry that load records, judged.
        let run = EngineRun {
            model: "gemma-4-26B-A4B-it-UD-Q4_K_M.gguf".into(),
            file_bytes,
            backend: budget.history_backend(),
            llama_version: history::effective_llama_version(),
            n_parallel,
            per_slot_ctx,
            outcome: LoadOutcome::Ok,
            measured: Some(measured),
            budget_bytes: budget.usable_bytes,
            at: 0,
            completed_story: false,
        };
        let proof = history::verdict_in(
            &[run.clone()],
            &run.model,
            file_bytes,
            &run.backend,
            &run.llama_version,
            n_parallel,
            per_slot_ctx,
        );
        let after = fit::assess(&inputs, proof, &no_band);
        println!("after the load: {:?} ({:?})", after.verdict, after.basis);
        assert_eq!(after.verdict, FitVerdict::FitsSpill);
        assert_eq!(after.basis, FitBasis::Measured);
        // And the spill stays out of what the card is said to have held.
        let band = history::size_band_in(&[run], "simulated_nvidia_dedicated", true);
        assert_eq!(band.demonstrated_capacity, None);
        placement
    }

    // A crash and a deliberate stop both leave no running child. These tests
    // pin that only the first is ever reported as an exit. They use real
    // short-lived processes, and `EngineProcess::stop` rather than
    // `LlamaServer::stop`, which would also delete a running app's PID file.

    #[cfg(unix)]
    fn spawn(script: &str) -> Child {
        Command::new("sh")
            .args(["-c", script])
            .kill_on_drop(true)
            .spawn()
            .expect("sh is available on every Unix")
    }

    #[cfg(unix)]
    const LONG_ENOUGH: Duration = Duration::from_secs(10);

    #[cfg(unix)]
    #[tokio::test]
    async fn an_exit_nobody_asked_for_is_remembered() {
        let process = EngineProcess::new();
        assert!(process.exit_within(Duration::ZERO).await.is_none(), "not launched yet");

        process.adopt(spawn("exit 3")).await;
        let status = process.exit_within(LONG_ENOUGH).await.expect("the process exited");
        assert_eq!(status.code(), Some(3));
        assert!(!process.is_running().await);

        // The fact outlives the look that found it, and a later stop of the
        // dead process does not rewrite it.
        process.stop().await;
        assert_eq!(process.exit_within(Duration::ZERO).await.and_then(|s| s.code()), Some(3));
    }

    /// The live case: `kill -9 <pid>` from outside the app.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_process_killed_from_outside_reads_as_an_exit() {
        use nix::sys::signal::{kill, Signal};
        use nix::unistd::Pid;
        use std::os::unix::process::ExitStatusExt;

        let process = EngineProcess::new();
        let child = spawn("sleep 30");
        let pid = child.id().expect("a running child has a pid");
        process.adopt(child).await;
        assert!(process.exit_within(Duration::ZERO).await.is_none(), "still running");

        kill(Pid::from_raw(pid as i32), Signal::SIGKILL).unwrap();
        let status = process.exit_within(LONG_ENOUGH).await.expect("the kill was observed");
        assert_eq!(status.signal(), Some(9));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_deliberate_stop_is_not_an_exit() {
        let process = EngineProcess::new();
        process.adopt(spawn("sleep 30")).await;

        process.stop().await;
        assert!(!process.is_running().await);
        // Not now, and not after waiting: nothing is left to report.
        let started = std::time::Instant::now();
        assert!(process.exit_within(LONG_ENOUGH).await.is_none());
        assert!(started.elapsed() < Duration::from_secs(2), "a stopped process is not waited on");
    }

    /// A cancelled load ends in `abort`.
    #[cfg(unix)]
    #[tokio::test]
    async fn an_aborted_load_is_not_an_exit() {
        let server = LlamaServer::new(ServerConfig::default());
        server.adopt_for_test(spawn("sleep 30")).await;

        server.abort().await.unwrap();
        assert!(server.unexpected_exit().await.is_none());
        assert_eq!(
            server.check_process().await.unwrap_err(),
            "Process terminated unexpectedly",
            "no exit status to describe: the app stopped it"
        );
    }

    /// App exit kills without asking and without waiting. It is still the
    /// app's own doing, and it must return even though `sleep` would have
    /// needed no time at all to honour a polite request.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_exit_kill_does_not_wait_and_is_not_an_exit() {
        use nix::sys::signal::kill;
        use nix::unistd::Pid;

        let process = EngineProcess::new();
        // Ignores SIGTERM, so a polite stop would take the full 5 seconds.
        let child = spawn("trap '' TERM; exec sleep 30");
        let pid = Pid::from_raw(child.id().expect("a running child has a pid") as i32);
        process.adopt(child).await;

        let started = std::time::Instant::now();
        assert!(process.kill_now());
        assert!(started.elapsed() < Duration::from_millis(250), "kill_now returned at once");
        assert!(!process.is_running().await);
        assert!(process.exit_within(Duration::ZERO).await.is_none());

        // And the process does die.
        let deadline = std::time::Instant::now() + LONG_ENOUGH;
        while kill(pid, None).is_ok() && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(kill(pid, None).is_err(), "the killed process is gone");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_observed_exit_is_what_the_load_loop_reports() {
        let server = LlamaServer::new(ServerConfig::default());
        server.adopt_for_test(spawn("exit 7")).await;

        let message = server.wait_for_exit().await;
        assert!(message.contains("exit code 7"), "{message}");
        assert_eq!(server.unexpected_exit().await.and_then(|s| s.code()), Some(7));
    }
}
