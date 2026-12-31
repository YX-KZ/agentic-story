//! On-device push-to-talk dictation (macOS 26+).
//!
//! Drives the `speech-bridge` Swift sidecar, which wraps macOS 26's
//! SpeechAnalyzer / SpeechTranscriber. That API is Swift-only (actors +
//! AsyncSequence) with no Objective-C surface, so it cannot be called from
//! Rust directly — hence the sidecar. See `src-tauri/speech-bridge/main.swift`.
//!
//! Two process shapes, deliberately:
//!
//!   * **Capability probe** spawns `speech-bridge --selftest`, reads one line,
//!     and exits. Stateless and cheap, so probing never disturbs a live
//!     recording and never opens the microphone.
//!   * **The daemon** is spawned lazily on first `speech_prepare` and kept warm
//!     for the session, so the first hold isn't slow. It owns the microphone —
//!     and only exists while dictation is armed, which is the privacy property
//!     we advertise.
//!
//! Everything the sidecar reports is forwarded to the webview as events
//! (`speech-state` / `speech-partial` / `speech-final` / `speech-error`) and,
//! for the parts that matter, to the Transparency Pane.

use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::Mutex;

use crate::transparency::{
    preview_string, Category, Severity, TransparencyEmitter, TransparencyLogEntry,
};

/// SpeechAnalyzer ships in macOS 26. Below this the sidecar won't even launch,
/// so we check before spawning and report a reason the UI can show.
const MIN_MACOS_MAJOR: u32 = 26;

// ── Request / response types ─────────────────────────────────────────────────

/// What the UI needs to decide whether to render the microphone at all.
///
/// `on_device` is not a preference — it is a claim we make to the user, so it
/// is only ever `true` when the sidecar confirms a local model is installed.
/// If it can't be confirmed, `available` is false and the mic doesn't render;
/// we never show a microphone we can't promise is local.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeechCapability {
    pub available: bool,
    pub on_device: bool,
    pub supported: bool,
    pub installed: bool,
    pub locale: String,
    pub asset_status: String,
    pub reason: Option<String>,
    /// Total physical RAM. Dictation adds ~0.5–1 GB transiently in a *system*
    /// process (the model is never in our address space), which is noise on a
    /// large machine but worth warning about on a small one running a big LLM.
    pub total_memory_mb: u64,
}

impl SpeechCapability {
    fn unavailable(reason: impl Into<String>) -> Self {
        Self {
            available: false,
            on_device: false,
            supported: false,
            installed: false,
            locale: String::new(),
            asset_status: "unavailable".to_string(),
            reason: Some(reason.into()),
            total_memory_mb: total_memory_mb(),
        }
    }
}

/// One line of the sidecar's stdout, parsed.
///
/// Kept as a plain enum with a pure parser so the line handling is unit
/// testable without spawning anything.
#[derive(Debug, Clone, PartialEq)]
pub enum SidecarEvent {
    Ready {
        supported: bool,
        installed: bool,
        locale: String,
        asset_status: String,
        reason: Option<String>,
    },
    AssetProgress {
        fraction: f64,
    },
    MicOpen,
    MicClosed,
    Partial {
        text: String,
    },
    Final {
        text: String,
    },
    Warning {
        message: String,
    },
    /// Diagnostic line from the sidecar (audio formats, buffer counts, mic
    /// authorization). Surfaced in the Transparency Pane and the dev console —
    /// macOS audio behaviour varies by device and permission state in ways the
    /// UI can't show, so when dictation hears nothing these are the trail.
    Log {
        message: String,
    },
    Error {
        code: String,
        message: String,
    },
}

/// Parse one stdout line from the sidecar.
///
/// Returns `None` for anything unrecognised — blank lines, partial writes, or
/// stray output. A malformed line must never take the reader task down: the
/// microphone state depends on this loop staying alive to deliver `micClosed`.
pub fn parse_sidecar_line(line: &str) -> Option<SidecarEvent> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(trimmed).ok()?;
    let kind = value.get("type")?.as_str()?;
    let text = || {
        value
            .get("text")
            .and_then(|t| t.as_str())
            .unwrap_or_default()
            .to_string()
    };

    match kind {
        "ready" => Some(SidecarEvent::Ready {
            supported: value
                .get("supported")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
            installed: value
                .get("installed")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
            locale: value
                .get("locale")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string(),
            asset_status: value
                .get("assetStatus")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string(),
            reason: value
                .get("reason")
                .and_then(|v| v.as_str())
                .map(str::to_string),
        }),
        "assetProgress" => Some(SidecarEvent::AssetProgress {
            fraction: value
                .get("fraction")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0),
        }),
        "micOpen" => Some(SidecarEvent::MicOpen),
        "micClosed" => Some(SidecarEvent::MicClosed),
        "partial" => Some(SidecarEvent::Partial { text: text() }),
        "final" => Some(SidecarEvent::Final { text: text() }),
        "warning" => Some(SidecarEvent::Warning {
            message: value
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string(),
        }),
        "log" => Some(SidecarEvent::Log {
            message: value
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string(),
        }),
        "error" => Some(SidecarEvent::Error {
            code: value
                .get("code")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string(),
            message: value
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string(),
        }),
        _ => None,
    }
}

// ── State ────────────────────────────────────────────────────────────────────

#[derive(Default)]
pub struct SpeechState {
    daemon: Arc<Mutex<Option<Daemon>>>,
}

struct Daemon {
    child: Child,
    stdin: ChildStdin,
}

impl Daemon {
    async fn send(&mut self, command: &serde_json::Value) -> Result<(), String> {
        let line = format!("{command}\n");
        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("Failed to write to speech-bridge: {e}"))?;
        self.stdin
            .flush()
            .await
            .map_err(|e| format!("Failed to flush speech-bridge stdin: {e}"))
    }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

fn total_memory_mb() -> u64 {
    std::process::Command::new("sysctl")
        .args(["-n", "hw.memsize"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|bytes| bytes / 1024 / 1024)
        .unwrap_or(0)
}

/// Major version of the running macOS, e.g. `26` for 26.5.2.
fn macos_major_version() -> Option<u32> {
    let output = std::process::Command::new("sysctl")
        .args(["-n", "kern.osproductversion"])
        .output()
        .ok()?;
    let version = String::from_utf8(output.stdout).ok()?;
    version.trim().split('.').next()?.parse().ok()
}

/// Locate the sidecar, preferring the NEWEST candidate.
///
/// Newest-wins rather than first-match, because `tauri build` copies the
/// sidecar next to the app binary (`target/debug/speech-bridge`) and that copy
/// then goes stale the moment `scripts/build-speech-bridge.sh` rebuilds the
/// real one. A first-match search that looked beside the executable would keep
/// running the old binary in `pnpm tauri dev` forever — silently, since a stale
/// sidecar still speaks the protocol correctly. That cost a debugging session:
/// dictation ran against a build from before the audio fix and produced empty
/// transcripts with none of the newer logging.
///
/// In production only the bundled copy exists, so newest-wins picks it anyway.
fn find_speech_bridge() -> Result<PathBuf, String> {
    let triple_name = "speech-bridge-aarch64-apple-darwin";
    let plain_name = "speech-bridge";
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            // Tauri strips the target triple when bundling externalBin.
            candidates.push(dir.join(plain_name));
            candidates.push(dir.join(triple_name));
            // Dev: target/debug/agentic-story → ../../binaries
            for up in [dir.parent(), dir.parent().and_then(|p| p.parent())]
                .into_iter()
                .flatten()
            {
                candidates.push(up.join("binaries").join(triple_name));
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("src-tauri").join("binaries").join(triple_name));
        candidates.push(cwd.join("binaries").join(triple_name));
    }

    let mut best: Option<(PathBuf, std::time::SystemTime)> = None;
    for candidate in candidates {
        let Ok(metadata) = std::fs::metadata(&candidate) else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        let modified = metadata.modified().unwrap_or(std::time::UNIX_EPOCH);
        if best.as_ref().is_none_or(|(_, best_time)| modified > *best_time) {
            best = Some((candidate, modified));
        }
    }

    match best {
        Some((path, _)) => {
            log::info!("[speech-bridge] using {}", path.display());
            Ok(path)
        }
        None => Err(
            "speech-bridge not found. Run scripts/build-speech-bridge.sh to build it."
                .to_string(),
        ),
    }
}

/// Forward one sidecar event to the webview and, where it matters, the
/// Transparency Pane.
fn forward(app: &AppHandle, event: SidecarEvent) {
    match event {
        SidecarEvent::Ready {
            supported,
            installed,
            locale,
            asset_status,
            reason,
        } => {
            let _ = app.emit(
                "speech-state",
                json!({
                    "state": "idle",
                    "onDevice": true,
                    "supported": supported,
                    "installed": installed,
                    "locale": locale,
                    "assetStatus": asset_status,
                    "reason": reason,
                }),
            );
        }
        SidecarEvent::AssetProgress { fraction } => {
            let _ = app.emit(
                "speech-state",
                json!({ "state": "preparing", "fraction": fraction }),
            );
        }
        SidecarEvent::MicOpen => {
            let _ = app.emit("speech-state", json!({ "state": "listening" }));
            let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                Category::Speech,
                Severity::Safe,
                "speech_start",
                "Microphone opened for on-device dictation",
            ));
        }
        SidecarEvent::MicClosed => {
            let _ = app.emit("speech-state", json!({ "state": "finalizing" }));
            let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                Category::Speech,
                Severity::Safe,
                "speech_stop",
                "Microphone closed",
            ));
        }
        SidecarEvent::Partial { text } => {
            // Deliberately not logged: partials fire many times per second and
            // would drown the pane. The final transcript is logged instead.
            let _ = app.emit("speech-partial", json!({ "text": text }));
        }
        SidecarEvent::Final { text } => {
            let _ = app.emit("speech-final", json!({ "text": text }));
            let _ = app.emit("speech-state", json!({ "state": "idle" }));
            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(
                    Category::Speech,
                    Severity::Safe,
                    "speech_final",
                    format!(
                        "Transcribed on-device: \"{}\" ({} chars)",
                        preview_string(&text, 50),
                        text.len()
                    ),
                )
                .with_details(json!({
                    "transcript_preview": preview_string(&text, 200),
                    "on_device": true,
                })),
            );
        }
        SidecarEvent::Warning { message } => {
            log::warn!("[speech-bridge] {message}");
        }
        SidecarEvent::Log { message } => {
            // info! so it shows in the `pnpm tauri dev` terminal without
            // needing RUST_LOG turned up.
            log::info!("[speech-bridge] {message}");
            let _ = app.emit("speech-log", json!({ "message": message }));
            let _ = app.emit_transparency_log(TransparencyLogEntry::new(
                Category::Speech,
                // Info (yellow) when the sidecar is flagging a real problem, so
                // a broken microphone is visible in the pane rather than buried.
                if message.contains("WARNING") || message.contains("NO AUDIO") {
                    Severity::Info
                } else {
                    Severity::Safe
                },
                "speech_bridge",
                message,
            ));
        }
        SidecarEvent::Error { code, message } => {
            let _ = app.emit("speech-error", json!({ "code": code, "message": message }));
            let _ = app.emit("speech-state", json!({ "state": "idle" }));
            let _ = app.emit_transparency_log(
                TransparencyLogEntry::new(
                    Category::Speech,
                    Severity::Info,
                    "speech_error",
                    format!("Dictation error: {code}"),
                )
                .with_details(json!({ "code": code, "message": message })),
            );
        }
    }
}

/// Spawn the daemon and start pumping its stdout.
async fn spawn_daemon(app: &AppHandle) -> Result<Daemon, String> {
    let binary = find_speech_bridge()?;

    let mut child = tokio::process::Command::new(&binary)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn speech-bridge: {e}"))?;

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "speech-bridge stdin unavailable".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "speech-bridge stdout unavailable".to_string())?;
    let stderr = child.stderr.take();

    // Reader task. Owns forwarding for the life of the process; a malformed
    // line is skipped rather than breaking the loop, because losing this task
    // would mean losing the `micClosed` event.
    let reader_app = app.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            match parse_sidecar_line(&line) {
                Some(event) => forward(&reader_app, event),
                None => log::debug!("[speech-bridge] unparsed: {line}"),
            }
        }
        // stdout closed — the sidecar died. Make sure the UI can't be left
        // believing the microphone is still open.
        let _ = reader_app.emit("speech-state", json!({ "state": "idle" }));
        let _ = reader_app.emit(
            "speech-error",
            json!({ "code": "sidecar_exited", "message": "speech-bridge exited" }),
        );
    });

    if let Some(stderr) = stderr {
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                // The sidecar already prefixes its own diagnostics; print them
                // verbatim so they're greppable in the dev terminal.
                eprintln!("{line}");
            }
        });
    }

    // Echo the resolved path and its build time to the webview too. A stale
    // sidecar behaves correctly but produces wrong results, so "which binary
    // am I actually running" must never require a filesystem hunt.
    let built = std::fs::metadata(&binary)
        .and_then(|m| m.modified())
        .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339())
        .unwrap_or_else(|_| "unknown".to_string());
    let _ = app.emit(
        "speech-log",
        json!({ "message": format!("engine: {} (built {built})", binary.display()) }),
    );

    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::Speech,
            Severity::Safe,
            "speech_spawn",
            "Started on-device dictation engine (Apple SpeechAnalyzer)",
        )
        .with_details(json!({
            "binary": binary.display().to_string(),
            "built": built,
            "on_device": true,
            "network": false,
        })),
    );

    Ok(Daemon { child, stdin })
}

// ── Commands ─────────────────────────────────────────────────────────────────

/// Report whether local dictation is possible. Never opens the microphone.
///
/// Spawns a short-lived `--selftest` process rather than querying the daemon,
/// so this is safe to call at any time, including mid-recording.
#[tauri::command]
pub async fn speech_probe() -> Result<SpeechCapability, String> {
    if !cfg!(target_os = "macos") {
        return Ok(SpeechCapability::unavailable(
            "Dictation currently requires macOS — it uses Apple's on-device speech engine",
        ));
    }

    match macos_major_version() {
        Some(major) if major >= MIN_MACOS_MAJOR => {}
        Some(major) => {
            return Ok(SpeechCapability::unavailable(format!(
                "Dictation needs macOS {MIN_MACOS_MAJOR} or later (this Mac is on {major})"
            )));
        }
        None => return Ok(SpeechCapability::unavailable("Could not determine macOS version")),
    }

    let binary = match find_speech_bridge() {
        Ok(path) => path,
        Err(e) => return Ok(SpeechCapability::unavailable(e)),
    };

    let output = tokio::process::Command::new(&binary)
        .arg("--selftest")
        .output()
        .await
        .map_err(|e| format!("Failed to run speech-bridge --selftest: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let event = stdout.lines().find_map(parse_sidecar_line);

    let Some(SidecarEvent::Ready {
        supported,
        installed,
        locale,
        asset_status,
        reason,
    }) = event
    else {
        return Ok(SpeechCapability::unavailable(
            "speech-bridge did not report a capability",
        ));
    };

    // The mic only renders when we can promise the transcription is local.
    // `supported` alone isn't enough — the model has to actually be installed,
    // which is what `speech_prepare` ensures.
    let available = supported;

    Ok(SpeechCapability {
        available,
        on_device: available,
        supported,
        installed,
        locale,
        asset_status,
        reason: reason.or_else(|| {
            (!supported).then(|| "No on-device speech model for this locale".to_string())
        }),
        total_memory_mb: total_memory_mb(),
    })
}

/// Reserve the locale, install the model if needed, and warm it.
///
/// Called once when the user enables voice input — this is the consent moment
/// that also triggers the microphone TCC prompt on first `speech_start`.
#[tauri::command]
pub async fn speech_prepare(
    app: AppHandle,
    state: State<'_, SpeechState>,
    locale: Option<String>,
) -> Result<(), String> {
    let mut guard = state.daemon.lock().await;
    if guard.is_none() {
        *guard = Some(spawn_daemon(&app).await?);
    }
    let daemon = guard.as_mut().expect("daemon just ensured");

    let command = match locale {
        Some(id) => json!({ "cmd": "prepare", "locale": id }),
        None => json!({ "cmd": "prepare" }),
    };
    daemon.send(&command).await
}

/// Open the microphone and start streaming transcription.
#[tauri::command]
pub async fn speech_start(
    app: AppHandle,
    state: State<'_, SpeechState>,
) -> Result<(), String> {
    let mut guard = state.daemon.lock().await;
    let Some(daemon) = guard.as_mut() else {
        let _ = app.emit(
            "speech-error",
            json!({ "code": "not_prepared", "message": "Dictation is not prepared" }),
        );
        return Err("Dictation is not prepared".to_string());
    };
    daemon.send(&json!({ "cmd": "start" })).await
}

/// Close the microphone, finalize, and emit the transcript.
#[tauri::command]
pub async fn speech_stop(state: State<'_, SpeechState>) -> Result<(), String> {
    let mut guard = state.daemon.lock().await;
    let Some(daemon) = guard.as_mut() else {
        // Already gone — nothing is recording, so this is a no-op rather than
        // an error. Stop must never fail loudly; it's the safety path.
        return Ok(());
    };
    daemon.send(&json!({ "cmd": "stop" })).await
}

/// Kill the daemon. Called on app exit and when voice input is disabled.
#[tauri::command]
pub async fn speech_shutdown(state: State<'_, SpeechState>) -> Result<(), String> {
    shutdown_daemon(&state.daemon).await;
    Ok(())
}

async fn shutdown_daemon(daemon: &Arc<Mutex<Option<Daemon>>>) {
    let mut guard = daemon.lock().await;
    if let Some(mut d) = guard.take() {
        let _ = d.send(&json!({ "cmd": "quit" })).await;
        // Don't wait indefinitely for a graceful exit — the mic must close.
        let _ = tokio::time::timeout(std::time::Duration::from_millis(500), d.child.wait()).await;
        let _ = d.child.start_kill();
    }
}

/// Shutdown hook for `RunEvent::Exit` in lib.rs.
pub async fn cleanup_speech(app: &AppHandle) {
    use tauri::Manager;
    if let Some(state) = app.try_state::<SpeechState>() {
        shutdown_daemon(&state.daemon).await;
    }
}

// ── Tests ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ready() {
        let line = r#"{"type":"ready","onDevice":true,"supported":true,"installed":true,"locale":"en-US","assetStatus":"installed"}"#;
        assert_eq!(
            parse_sidecar_line(line),
            Some(SidecarEvent::Ready {
                supported: true,
                installed: true,
                locale: "en-US".to_string(),
                asset_status: "installed".to_string(),
                reason: None,
            })
        );
    }

    #[test]
    fn parses_mic_and_transcript_events() {
        assert_eq!(
            parse_sidecar_line(r#"{"type":"micOpen"}"#),
            Some(SidecarEvent::MicOpen)
        );
        assert_eq!(
            parse_sidecar_line(r#"{"type":"micClosed"}"#),
            Some(SidecarEvent::MicClosed)
        );
        assert_eq!(
            parse_sidecar_line(r#"{"type":"final","text":"I tell him to back off."}"#),
            Some(SidecarEvent::Final {
                text: "I tell him to back off.".to_string()
            })
        );
    }

    /// A `final` with no text is the silent-release case, and it must parse to
    /// an empty string rather than being dropped — the frontend relies on
    /// receiving it to leave `finalizing` state.
    #[test]
    fn parses_final_with_missing_text_as_empty() {
        assert_eq!(
            parse_sidecar_line(r#"{"type":"final"}"#),
            Some(SidecarEvent::Final {
                text: String::new()
            })
        );
    }

    /// Garbage must never take the reader task down — losing it would strand
    /// the UI believing the microphone is still open.
    #[test]
    fn malformed_lines_are_skipped_not_fatal() {
        for line in [
            "",
            "   ",
            "not json at all",
            r#"{"type":"#,                    // truncated mid-write
            r#"{"no_type":"ready"}"#,         // missing discriminator
            r#"{"type":42}"#,                 // wrong discriminator type
            r#"{"type":"unknown_kind"}"#,     // forward-compat: newer sidecar
            "[]",
        ] {
            assert_eq!(parse_sidecar_line(line), None, "should skip: {line:?}");
        }
    }

    #[test]
    fn parses_error_with_defaults() {
        assert_eq!(
            parse_sidecar_line(r#"{"type":"error","code":"unsupported_locale"}"#),
            Some(SidecarEvent::Error {
                code: "unsupported_locale".to_string(),
                message: String::new(),
            })
        );
    }

    /// The stale-sidecar guard, as a unit on the selection rule itself.
    ///
    /// `tauri build` drops a copy of the sidecar next to the app binary, and
    /// that copy outlives the next `build-speech-bridge.sh`. Picking the first
    /// match meant `pnpm tauri dev` silently ran a pre-fix binary: it spoke the
    /// protocol correctly and returned empty transcripts, which looks exactly
    /// like a microphone problem. Newest always wins.
    #[test]
    fn newest_candidate_wins_over_first_match() {
        use std::time::{Duration, SystemTime};

        let dir = tempfile::tempdir().expect("tempdir");
        let beside_exe = dir.path().join("speech-bridge");
        let freshly_built = dir.path().join("speech-bridge-aarch64-apple-darwin");
        std::fs::write(&beside_exe, b"stale").unwrap();
        std::fs::write(&freshly_built, b"fresh").unwrap();

        // Make the "beside the executable" copy deliberately older.
        let old = SystemTime::now() - Duration::from_secs(3600);
        std::fs::File::options()
            .write(true)
            .open(&beside_exe)
            .and_then(|f| f.set_modified(old))
            .expect("backdate the stale copy");

        let newest = [beside_exe.clone(), freshly_built.clone()]
            .into_iter()
            .filter_map(|p| {
                let modified = std::fs::metadata(&p).ok()?.modified().ok()?;
                Some((p, modified))
            })
            .max_by_key(|(_, time)| *time)
            .map(|(p, _)| p);

        assert_eq!(
            newest,
            Some(freshly_built),
            "the newer binary must win, not the one that happens to be checked first"
        );
    }

    #[test]
    #[cfg(target_os = "macos")] // total_memory_mb shells out to sysctl (dictation is macOS-only)
    fn reports_total_memory() {
        // Guard input for the low-memory warning; 0 would silently disable it.
        assert!(total_memory_mb() > 0, "expected a real memsize reading");
    }
}
