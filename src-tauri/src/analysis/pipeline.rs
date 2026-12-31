//! Batch VLM analysis pipeline ("Describing images").
//!
//! Processes images sequentially through the VLM (single GPU slot) and
//! writes one `.txt` sidecar per image as soon as it is described, so a run
//! is resumable across launches: the next scan only queues what is still
//! missing. CLIP indexing is a separate pipeline (`media_index.rs`).
//!
//! Scale rules (2026-10-03, media scaling plan Phase 5):
//! - progress events carry **counts only** — their size never depends on how
//!   many images the run has already finished;
//! - a folder's images are walked here, so the launcher never ships a
//!   10k-path list over IPC;
//! - a photo the VLM cannot describe is recorded in `.vlm_failed` in the
//!   folder's root and is not retried every launch
//!   ([`FAILED_MAX_ATTEMPTS`]);
//! - cancel interrupts the request in flight ([`CancelHandle`]) instead of
//!   waiting for the VLM's 120 s timeout.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tokio::sync::Notify;

use super::format;
use super::media_index::{discover_images, DiscoveredImage};
use super::vlm;
use crate::transparency::{Category, Severity, TransparencyLogEntry};

/// Name of the per-folder failed list (dotfile: never media, never indexed).
pub const FAILED_LIST_NAME: &str = ".vlm_failed";

/// A photo that failed this many times with the same size + mtime is skipped
/// by the scan until the file changes or the user forces a re-analysis.
pub const FAILED_MAX_ATTEMPTS: u8 = 2;

/// Per-run cap on individual failure rows in the Transparency Pane; later
/// failures are counted and listed in the completion row instead.
const FAILURE_ROW_CAP: u32 = 10;

/// Progress information for the analysis pipeline. Counts only: the payload
/// size is independent of the batch size.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AnalysisProgress {
    /// Images processed so far (described, failed or skipped).
    pub current: u32,
    pub total: u32,
    pub current_file: String,
    /// Sidecars written (plus images that already had one, in file mode).
    pub completed: u32,
    pub failed: u32,
    /// The sidecar path most recently written, for the launcher's log line.
    pub last_written: Option<String>,
    pub last_error: Option<String>,
    pub is_running: bool,
}

/// Payload of `analysis_complete`: the final progress plus this run's
/// failures (bounded by the run, not by the library).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AnalysisComplete {
    #[serde(flatten)]
    pub progress: AnalysisProgress,
    /// Filenames that failed in this run, in order.
    pub failed_files: Vec<String>,
    pub cancelled: bool,
    pub elapsed_ms: u64,
}

/// What the pipeline reports; the command layer maps these onto Tauri events
/// and the Transparency Pane, tests collect them.
#[derive(Debug, Clone)]
pub enum AnalysisEvent {
    Progress(AnalysisProgress),
    Complete(AnalysisComplete),
    Log(TransparencyLogEntry),
}

/// Cancel signal for one run: a flag checked between images plus a `Notify`
/// that interrupts the VLM request in flight. One handle per run — a fresh
/// `Notify` carries no stale permit from an earlier cancel.
#[derive(Clone, Debug)]
pub struct CancelHandle {
    flag: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

impl Default for CancelHandle {
    fn default() -> Self {
        Self::new()
    }
}

impl CancelHandle {
    pub fn new() -> Self {
        Self {
            flag: Arc::new(AtomicBool::new(false)),
            notify: Arc::new(Notify::new()),
        }
    }

    pub fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
        // `notify_one` stores a permit when nobody is waiting yet, so a cancel
        // that lands between two awaits still interrupts the next request.
        self.notify.notify_one();
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
}

// ─── Failed list (`.vlm_failed`) ─────────────────────────────────────────

/// One line of `.vlm_failed`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FailedEntry {
    pub size: u64,
    pub mtime: i64,
    pub attempts: u8,
    pub reason: String,
}

/// The per-root list of images the VLM could not describe.
///
/// Derived data: one line per image,
/// `rel\tsize\tmtime\tattempts\treason`, rewritten atomically after each
/// failure, removed when empty. Unreadable lines are dropped on load.
#[derive(Debug)]
pub struct FailedList {
    path: PathBuf,
    entries: BTreeMap<String, FailedEntry>,
}

impl FailedList {
    pub fn path_for(root: &Path) -> PathBuf {
        root.join(FAILED_LIST_NAME)
    }

    /// Load the list at `root` (missing file ⇒ empty).
    pub fn load(root: &Path) -> Self {
        let path = Self::path_for(root);
        let mut entries = BTreeMap::new();
        if let Ok(text) = std::fs::read_to_string(&path) {
            for line in text.lines() {
                let mut parts = line.splitn(5, '\t');
                let (Some(rel), Some(size), Some(mtime), Some(attempts)) =
                    (parts.next(), parts.next(), parts.next(), parts.next())
                else {
                    continue;
                };
                let (Ok(size), Ok(mtime), Ok(attempts)) =
                    (size.parse::<u64>(), mtime.parse::<i64>(), attempts.parse::<u8>())
                else {
                    continue;
                };
                if rel.is_empty() {
                    continue;
                }
                entries.insert(
                    rel.to_string(),
                    FailedEntry {
                        size,
                        mtime,
                        attempts,
                        reason: parts.next().unwrap_or("").to_string(),
                    },
                );
            }
        }
        Self { path, entries }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn get(&self, rel: &str) -> Option<&FailedEntry> {
        self.entries.get(rel)
    }

    /// Skip the image while it is unchanged and has used up its attempts.
    pub fn should_skip(&self, rel: &str, size: u64, mtime: i64) -> bool {
        self.entries
            .get(rel)
            .map(|e| {
                crate::fs::stored_path::same_file_stamp((e.size, e.mtime), (size, mtime))
                    && e.attempts >= FAILED_MAX_ATTEMPTS
            })
            .unwrap_or(false)
    }

    /// Record a failure: another attempt on the same file, or attempt 1 of a
    /// changed file. Returns the attempt count now stored.
    pub fn record(&mut self, rel: &str, size: u64, mtime: i64, reason: &str) -> u8 {
        let reason = reason
            .chars()
            .map(|c| if c == '\t' || c == '\n' || c == '\r' { ' ' } else { c })
            .take(300)
            .collect::<String>();
        let attempts = match self.entries.get(rel) {
            Some(e) if crate::fs::stored_path::same_file_stamp((e.size, e.mtime), (size, mtime)) => {
                e.attempts.saturating_add(1)
            }
            _ => 1,
        };
        self.entries.insert(
            rel.to_string(),
            FailedEntry {
                size,
                mtime,
                attempts,
                reason,
            },
        );
        attempts
    }

    /// Record a file that can never be described as it stands (undecodable):
    /// stored with its attempts already used up, so it is skipped silently
    /// until its size or mtime changes. Returns true when this is news — the
    /// file wasn't already listed in this exhausted state — so the caller
    /// warns once, on the attempt, and never on later runs.
    pub fn record_exhausted(&mut self, rel: &str, size: u64, mtime: i64, reason: &str) -> bool {
        let news = !self.should_skip(rel, size, mtime);
        self.record(rel, size, mtime, reason);
        if let Some(e) = self.entries.get_mut(rel) {
            e.attempts = FAILED_MAX_ATTEMPTS;
        }
        news
    }

    /// Forget an image (it was described, or the user forced a retry).
    pub fn clear(&mut self, rel: &str) -> bool {
        self.entries.remove(rel).is_some()
    }

    pub fn clear_all(&mut self) {
        self.entries.clear();
    }

    /// Rewrite the file atomically; an empty list removes it.
    pub fn save(&self) -> std::io::Result<()> {
        if self.entries.is_empty() {
            match std::fs::remove_file(&self.path) {
                Ok(()) => return Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(e) => return Err(e),
            }
        }
        let mut text = String::new();
        for (rel, e) in &self.entries {
            text.push_str(&format!(
                "{}\t{}\t{}\t{}\t{}\n",
                rel, e.size, e.mtime, e.attempts, e.reason
            ));
        }
        crate::fs::write_atomic_str(&self.path, &text)
    }
}

// ─── Scan ────────────────────────────────────────────────────────────────

/// One root folder's sidecar summary (counts only — no paths cross IPC).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SidecarScanFolder {
    pub path: String,
    /// Images under the root (subfolders included, reserved paths excluded).
    pub images: u32,
    /// Images with no sidecar that the next run will describe. Any of these
    /// is what makes the launcher offer the analysis-model download.
    pub missing: u32,
    /// Images with no sidecar skipped because `.vlm_failed` has used up their
    /// attempts.
    pub failed_skipped: u32,
}

/// Summary of a sidecar scan over several roots.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SidecarScan {
    pub folders: Vec<SidecarScanFolder>,
    pub total_images: u32,
    pub total_missing: u32,
    pub total_failed_skipped: u32,
}

/// One root folder's work for a run.
#[derive(Debug, Clone)]
pub struct AnalysisJob {
    pub root: PathBuf,
    pub files: Vec<DiscoveredImage>,
    /// DEV TOOLING — prompt experiments: when set, every image is described
    /// (existing sidecars are neither read nor touched) and the result is
    /// written under this directory as `<rel>.txt` instead of beside the
    /// image; the folder's failed list is left alone too.
    pub output_root: Option<PathBuf>,
    /// A consented re-describe: images that already have a description are
    /// described again. The old text is **kept** — copied to
    /// `<sidecar>.pre-<stamp>` before the VLM call — and replaced only when
    /// the new description is written; a failed call leaves it in place.
    pub redo: bool,
}

/// Backup name for a sidecar about to be rewritten: `photo.txt.pre-<stamp>`.
pub fn sidecar_backup_path(sidecar: &Path, stamp: &str) -> PathBuf {
    let name = sidecar.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    sidecar.with_file_name(format!("{name}.pre-{stamp}"))
}

/// Keep the current description before a re-describe overwrites it. Returns
/// the backup path, or `None` when the image has no sidecar.
fn backup_sidecar(image: &Path, stamp: &str) -> Result<Option<PathBuf>, String> {
    let Some(sidecar) = format::sidecar_read_path(image) else { return Ok(None) };
    let backup = sidecar_backup_path(&sidecar, stamp);
    std::fs::copy(&sidecar, &backup)
        .map_err(|e| format!("Could not back up {} to {}: {e}", sidecar.display(), backup.display()))?;
    Ok(Some(backup))
}

/// `YYYYMMDD-HHMM` for backup names, once per run.
pub fn run_stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    // Civil date from a Unix timestamp (Howard Hinnant's algorithm), UTC.
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}{m:02}{d:02}-{:02}{:02}", rem / 3600, (rem % 3600) / 60)
}

/// Jobs for a prompt experiment: `(root, scratch dir for that root)` pairs,
/// every image pending, nothing deleted.
pub fn plan_scratch_jobs(roots: &[(PathBuf, PathBuf)]) -> Vec<AnalysisJob> {
    roots
        .iter()
        .map(|(root, out)| {
            let (_, files) = plan_folder(root, true);
            AnalysisJob { root: root.clone(), files, output_root: Some(out.clone()), redo: false }
        })
        .collect()
}

/// Write a scratch sidecar at `<out>/<rel>.txt` (parents created, tmp → rename).
fn write_scratch_sidecar(out: &Path, rel: &str, content: &str) -> Result<PathBuf, String> {
    let sidecar_path = out.join(format!("{rel}.txt"));
    if let Some(dir) = sidecar_path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Failed to create {}: {e}", dir.display()))?;
    }
    let tmp_path = sidecar_path.with_extension("txt.tmp");
    std::fs::write(&tmp_path, content).map_err(|e| format!("Failed to write scratch sidecar tmp: {e}"))?;
    std::fs::rename(&tmp_path, &sidecar_path).map_err(|e| format!("Failed to rename scratch sidecar: {e}"))?;
    Ok(sidecar_path)
}

/// Walk one root and split its images into the summary + the pending list.
///
/// `force` ignores existing sidecars and the failed list (the caller deletes
/// them), so every image is pending.
pub fn plan_folder(root: &Path, force: bool) -> (SidecarScanFolder, Vec<DiscoveredImage>) {
    let failed = FailedList::load(root);
    let mut summary = SidecarScanFolder {
        path: root.display().to_string(),
        ..Default::default()
    };
    let mut pending = Vec::new();
    for image in discover_images(root) {
        summary.images += 1;
        if !force {
            if format::has_sidecar(&image.path) {
                continue;
            }
            if failed.should_skip(&image.rel, image.size, image.mtime) {
                summary.failed_skipped += 1;
                continue;
            }
        }
        summary.missing += 1;
        pending.push(image);
    }
    (summary, pending)
}

/// Scan several roots for images missing a sidecar (summary only).
pub fn scan_folders(roots: &[PathBuf]) -> SidecarScan {
    let mut scan = SidecarScan::default();
    for root in roots {
        let (summary, _) = plan_folder(root, false);
        scan.total_images += summary.images;
        scan.total_missing += summary.missing;
        scan.total_failed_skipped += summary.failed_skipped;
        scan.folders.push(summary);
    }
    scan
}

/// Build the jobs for a run over whole folders. `force` = re-describe:
/// every image is pending, the failed list is cleared, and existing
/// descriptions are backed up (never deleted) as each image is processed.
pub fn plan_folder_jobs(roots: &[PathBuf], force: bool) -> Vec<AnalysisJob> {
    roots
        .iter()
        .map(|root| {
            if force {
                let mut failed = FailedList::load(root);
                failed.clear_all();
                let _ = failed.save();
            }
            let (_, files) = plan_folder(root, force);
            AnalysisJob {
                root: root.to_path_buf(),
                files,
                output_root: None,
                redo: force,
            }
        })
        .collect()
}

/// Build the jobs for a run over explicit files (the tester's per-image
/// re-analysis): one job per parent folder, keys relative to that folder.
/// `force` clears the files' failed-list entries; their sidecars are backed
/// up, not deleted, when the new description is written.
pub fn plan_file_jobs(paths: &[PathBuf], force: bool) -> Vec<AnalysisJob> {
    let mut by_root: BTreeMap<PathBuf, Vec<DiscoveredImage>> = BTreeMap::new();
    for path in paths {
        let root = path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let rel = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let (size, mtime) = std::fs::metadata(path)
            .map(|m| {
                let mtime = m
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);
                (m.len(), mtime)
            })
            .unwrap_or((0, 0));
        if force {
            let mut failed = FailedList::load(&root);
            if failed.clear(&rel) {
                let _ = failed.save();
            }
        }
        by_root.entry(root).or_default().push(DiscoveredImage {
            rel,
            path: path.clone(),
            size,
            mtime,
            hash: Default::default(),
        });
    }
    by_root
        .into_iter()
        .map(|(root, files)| AnalysisJob { root, files, output_root: None, redo: force })
        .collect()
}

// ─── Run ─────────────────────────────────────────────────────────────────

/// Run the VLM analysis pipeline over `jobs`.
///
/// Sequential (the VLM is single-slot on the GPU). Reports through `emit`;
/// `progress_lock` mirrors the latest progress for `get_analysis_progress`.
/// Returns the completion payload (also emitted).
pub async fn run_analysis<E>(
    jobs: Vec<AnalysisJob>,
    vlm_port: u16,
    vlm_prompt: Option<String>,
    cancel: CancelHandle,
    progress_lock: Arc<tokio::sync::Mutex<AnalysisProgress>>,
    emit: E,
) -> AnalysisComplete
where
    E: Fn(AnalysisEvent) + Send + Sync,
{
    let started = Instant::now();
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            let done = AnalysisComplete {
                progress: AnalysisProgress {
                    last_error: Some(format!("Failed to create HTTP client: {}", e)),
                    ..Default::default()
                },
                ..Default::default()
            };
            emit(AnalysisEvent::Complete(done.clone()));
            return done;
        }
    };

    let total: u32 = jobs.iter().map(|j| j.files.len() as u32).sum();
    let mut progress = AnalysisProgress {
        total,
        is_running: true,
        ..Default::default()
    };
    let mut failed_files: Vec<String> = Vec::new();
    let mut failure_rows: u32 = 0;
    let mut undecodable: u32 = 0;
    // Re-describe runs back up each existing description under one stamp.
    let stamp = run_stamp();
    let mut backups = 0usize;
    let mut cancelled = false;

    let publish = |p: &AnalysisProgress| {
        emit(AnalysisEvent::Progress(p.clone()));
    };
    publish(&progress);
    *progress_lock.lock().await = progress.clone();

    // Caller override (debug tools) > models.yml `vlm.prompt` > built-in.
    let base_prompt = vlm_prompt.unwrap_or_else(vlm::analysis_prompt);

    'jobs: for job in &jobs {
        let mut failed_list = FailedList::load(&job.root);
        let failed_list_path = FailedList::path_for(&job.root);

        for image in &job.files {
            if cancel.is_cancelled() {
                cancelled = true;
                break 'jobs;
            }

            let path = &image.path;
            let filename = path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            progress.current_file = filename.clone();

            // Explicit-file runs may name an image that already has a sidecar
            // (a re-describe or a scratch run describes everything regardless).
            if job.output_root.is_none() && !job.redo && format::has_sidecar(path) {
                progress.current += 1;
                progress.completed += 1;
                publish(&progress);
                *progress_lock.lock().await = progress.clone();
                continue;
            }

            log::info!("Analyzing: {} (path: {})", filename, path.display());

            // Enrich the prompt with metadata embedded in the file (EXIF via
            // the vendored FFmpeg, XMP/creator keywords via a std-only scan).
            // Hints only — the VLM folds them into its description/tags.
            let metadata = {
                let path = path.clone();
                tokio::task::spawn_blocking(move || {
                    crate::media::exif::extract_image_metadata(&path)
                })
                .await
                .unwrap_or_default()
            };
            let full_prompt = match crate::media::exif::format_metadata_block(&metadata) {
                Some(block) => {
                    log::info!("File metadata hints for {}:\n{}", filename, block);
                    format!("{}\n\n{}", base_prompt, block)
                }
                None => base_prompt.to_string(),
            };

            // The request is interruptible: cancel resolves within the time it
            // takes the runtime to poll, not the request's 120 s timeout.
            let outcome = tokio::select! {
                r = vlm::analyze_image(&client, path, vlm_port, Some(&full_prompt)) => Some(r),
                _ = cancel.notified() => None,
            };
            let Some(outcome) = outcome else {
                cancelled = true;
                break 'jobs;
            };

            // A re-describe keeps the old text: back it up before the write.
            let backup = if job.redo && job.output_root.is_none() {
                match backup_sidecar(path, &stamp) {
                    Ok(b) => b,
                    Err(e) => {
                        log::error!("{e}");
                        progress.failed += 1;
                        progress.last_error = Some(e);
                        failed_files.push(filename.clone());
                        progress.current += 1;
                        publish(&progress);
                        *progress_lock.lock().await = progress.clone();
                        continue;
                    }
                }
            } else {
                None
            };
            let result = outcome.and_then(|raw_output| {
                log::info!("VLM returned {} bytes for {}", raw_output.len(), filename);
                let (description, tags, text) = format::parse_vlm_output(&raw_output);
                log::info!(
                    "Parsed: desc={} chars, {} tags, text={} chars for {}",
                    description.len(),
                    tags.len(),
                    text.as_deref().map_or(0, str::len),
                    filename
                );
                let sidecar_content =
                    format::format_sidecar(&description, text.as_deref(), &tags);
                match &job.output_root {
                    Some(out) => write_scratch_sidecar(out, &image.rel, &sidecar_content),
                    None => format::write_sidecar(path, &sidecar_content),
                }
                .map_err(|e| format!("Failed to write sidecar for {}: {}", filename, e))
            });

            match result {
                Ok(sidecar_path) => {
                    log::info!("Wrote sidecar {}", sidecar_path.display());
                    if let Some(b) = &backup {
                        backups += 1;
                        log::info!("Previous description kept as {}", b.display());
                    }
                    progress.completed += 1;
                    progress.last_written = Some(sidecar_path.display().to_string());
                    if job.output_root.is_none() && failed_list.clear(&image.rel) {
                        if let Err(e) = failed_list.save() {
                            log::warn!("Could not update {}: {}", failed_list_path.display(), e);
                        }
                    }
                }
                Err(err_msg) if vlm::is_undecodable_error(&err_msg) => {
                    // Not an engine failure and not retryable: the file is
                    // broken. Skip it for good (until it changes) and tell the
                    // user once, now, so they can replace or remove it.
                    log::warn!("{}", err_msg);
                    undecodable += 1;
                    if job.output_root.is_none() {
                        let news =
                            failed_list.record_exhausted(&image.rel, image.size, image.mtime, &err_msg);
                        let list_write = failed_list.save();
                        if let Err(e) = &list_write {
                            log::warn!("Could not write {}: {}", failed_list_path.display(), e);
                        }
                        failure_rows += u32::from(news);
                        if news && failure_rows <= FAILURE_ROW_CAP {
                            let mut entry = TransparencyLogEntry::new(
                                Category::Media,
                                Severity::Warning,
                                "vlm_analysis",
                                format!(
                                    "Can't decode {}, skipped. Replace or remove the file.",
                                    filename
                                ),
                            )
                            .with_details(serde_json::json!({
                                "file": path.display().to_string(),
                                "reason": err_msg,
                                "reason_kind": "undecodable",
                                "failed_list": failed_list_path.display().to_string(),
                                "disk_operation": {
                                    "op": "write",
                                    "file": failed_list_path.display().to_string(),
                                    "entries": failed_list.len(),
                                    "ok": list_write.is_ok(),
                                },
                            }));
                            if failure_rows == FAILURE_ROW_CAP {
                                entry.message.push_str(
                                    " — further failures in this run are counted in the summary",
                                );
                            }
                            emit(AnalysisEvent::Log(entry));
                        }
                    }
                }
                Err(err_msg) => {
                    let err_msg = if err_msg.starts_with("Failed to write sidecar") {
                        err_msg
                    } else {
                        format!("VLM analysis failed for {}: {}", filename, err_msg)
                    };
                    log::error!("{}", err_msg);
                    progress.failed += 1;
                    progress.last_error = Some(err_msg.clone());
                    failed_files.push(filename.clone());
                    if job.output_root.is_some() {
                        // Scratch run: the real folder's failed list stays untouched.
                        progress.current += 1;
                        publish(&progress);
                        *progress_lock.lock().await = progress.clone();
                        continue;
                    }
                    let attempts =
                        failed_list.record(&image.rel, image.size, image.mtime, &err_msg);
                    let list_write = failed_list.save();
                    if let Err(e) = &list_write {
                        log::warn!("Could not write {}: {}", failed_list_path.display(), e);
                    }
                    failure_rows += 1;
                    if failure_rows <= FAILURE_ROW_CAP {
                        let retry = if attempts >= FAILED_MAX_ATTEMPTS {
                            "will not be retried until the file changes".to_string()
                        } else {
                            format!("attempt {} of {}", attempts, FAILED_MAX_ATTEMPTS)
                        };
                        let mut entry = TransparencyLogEntry::new(
                            Category::Media,
                            Severity::Warning,
                            "vlm_analysis",
                            format!("Could not describe {} ({})", filename, retry),
                        )
                        .with_details(serde_json::json!({
                            "file": path.display().to_string(),
                            "reason": err_msg,
                            "attempts": attempts,
                            "failed_list": failed_list_path.display().to_string(),
                            "disk_operation": {
                                "op": "write",
                                "file": failed_list_path.display().to_string(),
                                "entries": failed_list.len(),
                                "ok": list_write.is_ok(),
                            },
                        }));
                        if failure_rows == FAILURE_ROW_CAP {
                            entry.message.push_str(
                                " — further failures in this run are counted in the summary",
                            );
                        }
                        emit(AnalysisEvent::Log(entry));
                    }
                }
            }

            progress.current += 1;
            publish(&progress);
            *progress_lock.lock().await = progress.clone();
        }
    }

    progress.is_running = false;
    progress.current_file = String::new();
    publish(&progress);
    *progress_lock.lock().await = progress.clone();

    let done = AnalysisComplete {
        progress: progress.clone(),
        failed_files: failed_files.clone(),
        cancelled,
        elapsed_ms: started.elapsed().as_millis() as u64,
    };

    let (severity, verb) = match (cancelled, progress.failed) {
        (true, _) => (Severity::Safe, "cancelled"),
        (false, 0) => (Severity::Safe, "complete"),
        (false, _) => (Severity::Warning, "complete with failures"),
    };
    emit(AnalysisEvent::Log(
        TransparencyLogEntry::new(
            Category::Media,
            severity,
            "vlm_analysis",
            format!(
                "Describing images {}: {} described, {} failed, {} of {} processed in {:.1} s{}{}",
                verb,
                progress.completed,
                progress.failed,
                progress.current,
                progress.total,
                started.elapsed().as_secs_f64(),
                if undecodable > 0 {
                    format!(" — {undecodable} undecodable skipped")
                } else {
                    String::new()
                },
                if backups > 0 {
                    format!(" — {backups} previous description{} kept as .txt.pre-{stamp}", if backups == 1 { "" } else { "s" })
                } else {
                    String::new()
                }
            ),
        )
        .with_details(serde_json::json!({
            "completed": progress.completed,
            "failed": progress.failed,
            "processed": progress.current,
            "total": progress.total,
            "cancelled": cancelled,
            "undecodable_skipped": undecodable,
            "backups": backups,
            "backup_suffix": if backups > 0 { Some(format!(".pre-{stamp}")) } else { None },
            "failed_files": failed_files.iter().take(50).collect::<Vec<_>>(),
            "failed_files_truncated": failed_files.len() > 50,
            "elapsed_ms": done.elapsed_ms,
        })),
    ));
    emit(AnalysisEvent::Complete(done.clone()));

    log::info!(
        "Analysis {}: {} succeeded, {} failed",
        verb,
        progress.completed,
        progress.failed
    );
    done
}

impl CancelHandle {
    /// Resolves when [`CancelHandle::cancel`] is called (now or earlier).
    pub async fn notified(&self) {
        if self.is_cancelled() {
            return;
        }
        self.notify.notified().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn touch(dir: &Path, rel: &str) -> PathBuf {
        let p = dir.join(rel);
        if let Some(parent) = p.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(&p, b"not really an image").unwrap();
        p
    }

    /// A re-describe never deletes a description: the old text is copied to
    /// `<sidecar>.pre-<stamp>` and the sidecar itself is left for the write
    /// to replace. Planning with `force` no longer removes anything.
    #[test]
    fn redo_backs_up_the_sidecar_instead_of_deleting_it() {
        let dir = tempfile::tempdir().unwrap();
        let image = touch(dir.path(), "photo.jpg");
        let sidecar = dir.path().join("photo.txt");
        std::fs::write(&sidecar, "An old description.\n\nold, tags\n").unwrap();

        let jobs = plan_folder_jobs(&[dir.path().to_path_buf()], true);
        assert_eq!(jobs.len(), 1);
        assert!(jobs[0].redo);
        assert_eq!(jobs[0].files.len(), 1, "a forced run lists the described image");
        assert!(sidecar.is_file(), "planning must not delete the description");

        let backup = backup_sidecar(&image, "20261018-1500").unwrap().unwrap();
        assert_eq!(backup, dir.path().join("photo.txt.pre-20261018-1500"));
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), "An old description.\n\nold, tags\n");
        assert!(sidecar.is_file(), "the live description is kept until the new one is written");
        // An image without a description has nothing to back up.
        let bare = touch(dir.path(), "bare.jpg");
        assert_eq!(backup_sidecar(&bare, "20261018-1500").unwrap(), None);
        // The stamp is a sortable YYYYMMDD-HHMM.
        let stamp = run_stamp();
        assert_eq!(stamp.len(), 13);
        assert_eq!(&stamp[8..9], "-");
    }

    #[test]
    fn progress_payload_size_is_independent_of_batch_size() {
        let small = AnalysisProgress {
            current: 3,
            total: 5,
            completed: 3,
            ..Default::default()
        };
        let big = AnalysisProgress {
            current: 9_999,
            total: 10_000,
            completed: 9_990,
            failed: 9,
            ..Default::default()
        };
        let a = serde_json::to_vec(&small).unwrap().len();
        let b = serde_json::to_vec(&big).unwrap().len();
        // Only the digit widths differ.
        assert!(b - a < 24, "small {a} B, big {b} B");
    }

    #[test]
    fn failed_list_roundtrip_and_retry_policy() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut list = FailedList::load(root);
        assert!(list.is_empty());

        assert_eq!(list.record("a.jpg", 10, 100, "VLM said\tno\nway"), 1);
        assert!(!list.should_skip("a.jpg", 10, 100), "one attempt left");
        assert_eq!(list.record("a.jpg", 10, 100, "again"), 2);
        assert!(list.should_skip("a.jpg", 10, 100));
        // The file changed: attempts start over and it is retried.
        assert!(!list.should_skip("a.jpg", 11, 100));
        assert_eq!(list.record("a.jpg", 11, 100, "changed"), 1);
        list.save().unwrap();

        let reloaded = FailedList::load(root);
        let e = reloaded.get("a.jpg").unwrap();
        assert_eq!((e.size, e.mtime, e.attempts), (11, 100, 1));
        assert_eq!(e.reason, "changed");
        assert!(FailedList::path_for(root).is_file());

        // Clearing the last entry removes the file.
        let mut reloaded = reloaded;
        assert!(reloaded.clear("a.jpg"));
        reloaded.save().unwrap();
        assert!(!FailedList::path_for(root).exists());

        // Tabs/newlines in a reason never break the line format.
        let mut list = FailedList::load(root);
        list.record("b.jpg", 1, 2, "x\ty\nz");
        list.save().unwrap();
        let text = std::fs::read_to_string(FailedList::path_for(root)).unwrap();
        assert_eq!(text, "b.jpg\t1\t2\t1\tx y z\n");
        let bad = FailedList::path_for(root);
        std::fs::write(&bad, "garbage line\nb.jpg\t1\t2\t1\tok\n\t1\t2\t3\t\n").unwrap();
        let list = FailedList::load(root);
        assert_eq!(list.len(), 1);
    }

    #[test]
    fn plan_folder_skips_described_and_exhausted_images() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let a = touch(root, "a.jpg");
        touch(root, "outfit/01/b.png");
        touch(root, "c.jpeg");
        touch(root, "lora/train.png"); // reserved: never counted
        std::fs::write(root.join("a.txt"), "described\n").unwrap();

        let (summary, pending) = plan_folder(root, false);
        assert_eq!(summary.images, 3);
        assert_eq!(summary.missing, 2);
        assert_eq!(summary.failed_skipped, 0);
        let rels: Vec<&str> = pending.iter().map(|p| p.rel.as_str()).collect();
        assert_eq!(rels, vec!["c.jpeg", "outfit/01/b.png"]);

        // Exhaust c.jpeg's attempts: it drops out of the pending list.
        let c = &pending[0];
        let mut list = FailedList::load(root);
        list.record(&c.rel, c.size, c.mtime, "nope");
        list.record(&c.rel, c.size, c.mtime, "nope");
        list.save().unwrap();
        let (summary, pending) = plan_folder(root, false);
        assert_eq!(summary.missing, 1);
        assert_eq!(summary.failed_skipped, 1);
        assert_eq!(pending[0].rel, "outfit/01/b.png");

        // force (re-describe): everything is pending again and the failed
        // list goes; the existing description stays (backed up, then
        // replaced, only when its new description is written).
        let jobs = plan_folder_jobs(&[root.to_path_buf()], true);
        assert_eq!(jobs[0].files.len(), 3);
        assert!(jobs[0].redo);
        assert!(a.with_extension("txt").exists(), "a re-describe never deletes a description");
        assert!(!FailedList::path_for(root).exists());

        let scan = scan_folders(&[root.to_path_buf()]);
        assert_eq!(scan.total_images, 3);
        assert_eq!(scan.total_missing, 2);
        assert_eq!(scan.folders.len(), 1);
    }

    #[test]
    fn plan_file_jobs_groups_by_parent() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let a = touch(root, "x/a.jpg");
        let b = touch(root, "y/b.jpg");
        let c = touch(root, "x/c.png");
        let jobs = plan_file_jobs(&[a, b, c], false);
        assert_eq!(jobs.len(), 2);
        assert_eq!(jobs[0].root, root.join("x"));
        let rels: Vec<&str> = jobs[0].files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(rels, vec!["a.jpg", "c.png"]);
        assert_eq!(jobs[1].root, root.join("y"));
    }

    /// A VLM that accepts the connection and never answers: cancel must
    /// return within well under the request timeout.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn cancel_interrupts_the_request_in_flight() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let _server = std::thread::spawn(move || {
            // Hold every connection open without replying.
            let mut held = Vec::new();
            while let Ok((stream, _)) = listener.accept() {
                held.push(stream);
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        // A real (tiny) PNG so the request is actually sent.
        let img = image::RgbImage::from_pixel(4, 4, image::Rgb([200, 100, 50]));
        let path = root.join("a.png");
        img.save(&path).unwrap();
        let jobs = plan_folder_jobs(&[root.to_path_buf()], false);
        assert_eq!(jobs[0].files.len(), 1);

        let cancel = CancelHandle::new();
        let events: Arc<Mutex<Vec<AnalysisEvent>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let lock = Arc::new(tokio::sync::Mutex::new(AnalysisProgress::default()));
        let canceller = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            canceller.cancel();
        });

        let t = Instant::now();
        let done = run_analysis(jobs, port, Some("describe".into()), cancel, lock.clone(), move |e| {
            sink.lock().unwrap().push(e);
        })
        .await;
        let elapsed = t.elapsed();
        assert!(done.cancelled, "run should report the cancel");
        assert!(
            elapsed < std::time::Duration::from_secs(5),
            "cancel took {elapsed:?}"
        );
        assert_eq!(done.progress.current, 0);
        assert!(!lock.lock().await.is_running);
        let events = events.lock().unwrap();
        assert!(matches!(events.last(), Some(AnalysisEvent::Complete(_))));
        // Nothing was written: no sidecar, no failed list.
        assert!(!root.join("a.txt").exists());
        assert!(!FailedList::path_for(root).exists());
    }

    /// A VLM that returns garbage: the image lands in `.vlm_failed`, counts
    /// as failed, and is not queued again once its attempts are used up.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn failed_image_is_recorded_and_not_requeued() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let _server = std::thread::spawn(move || {
            while let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 65536];
                let _ = stream.read(&mut buf);
                let body = "not json";
                let _ = write!(
                    stream,
                    "HTTP/1.1 500 Internal Server Error\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let img = image::RgbImage::from_pixel(4, 4, image::Rgb([1, 2, 3]));
        img.save(root.join("a.png")).unwrap();

        for attempt in 1..=FAILED_MAX_ATTEMPTS {
            let jobs = plan_folder_jobs(&[root.to_path_buf()], false);
            assert_eq!(jobs[0].files.len(), 1, "attempt {attempt} still pending");
            let lock = Arc::new(tokio::sync::Mutex::new(AnalysisProgress::default()));
            let done = run_analysis(jobs, port, Some("describe".into()), CancelHandle::new(), lock, |_| {}).await;
            assert_eq!(done.progress.failed, 1);
            assert_eq!(done.failed_files, vec!["a.png".to_string()]);
            assert_eq!(FailedList::load(root).get("a.png").unwrap().attempts, attempt);
        }
        // Attempts used up: the scan skips it and the plan is empty.
        let (summary, pending) = plan_folder(root, false);
        assert_eq!(summary.failed_skipped, 1);
        assert!(pending.is_empty());
        assert!(!root.join("a.txt").exists());
    }

    /// A truncated PNG never reaches the VLM: it is recorded as exhausted,
    /// warned about once (yellow row, `reason_kind: undecodable`), skipped
    /// silently on the next run, and retried if the file changes.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn undecodable_image_is_skipped_and_warned_once() {
        use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let hits = Arc::new(AtomicUsize::new(0));
        let server_hits = hits.clone();
        let _server = std::thread::spawn(move || {
            while let Ok((_stream, _)) = listener.accept() {
                server_hits.fetch_add(1, AtomicOrdering::SeqCst);
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let good = root.join("broken.png");
        let img = image::RgbImage::from_fn(64, 64, |x, y| image::Rgb([x as u8, y as u8, 7]));
        let mut png = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        std::fs::write(&good, &png[..png.len() / 2]).unwrap();

        let run = |events: Arc<Mutex<Vec<AnalysisEvent>>>| async move {
            let jobs = plan_folder_jobs(&[root.to_path_buf()], false);
            let lock = Arc::new(tokio::sync::Mutex::new(AnalysisProgress::default()));
            run_analysis(jobs, port, Some("describe".into()), CancelHandle::new(), lock, move |e| {
                events.lock().unwrap().push(e);
            })
            .await
        };
        let warnings = |events: &Arc<Mutex<Vec<AnalysisEvent>>>| {
            events
                .lock()
                .unwrap()
                .iter()
                .filter(|e| matches!(e, AnalysisEvent::Log(l)
                    if l.message.starts_with("Can't decode")))
                .count()
        };

        let first = Arc::new(Mutex::new(Vec::new()));
        let done = run(first.clone()).await;
        assert_eq!(hits.load(AtomicOrdering::SeqCst), 0, "server must not be called");
        assert_eq!(done.progress.failed, 0, "undecodable is a skip, not an engine failure");
        assert!(!root.join("broken.txt").exists());
        assert_eq!(
            FailedList::load(root).get("broken.png").unwrap().attempts,
            FAILED_MAX_ATTEMPTS
        );
        assert_eq!(warnings(&first), 1);

        // Next scan: exhausted and unchanged, so nothing is planned or said.
        let (summary, pending) = plan_folder(root, false);
        assert_eq!(summary.failed_skipped, 1);
        assert!(pending.is_empty());

        // The file changes: it is tried again (and warned about again).
        std::fs::write(&good, &png[..png.len() / 3]).unwrap();
        let second = Arc::new(Mutex::new(Vec::new()));
        run(second.clone()).await;
        assert_eq!(warnings(&second), 1);
        assert_eq!(hits.load(AtomicOrdering::SeqCst), 0);
    }
}
