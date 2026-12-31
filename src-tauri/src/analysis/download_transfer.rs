//! Transport-independent preparation, space checks, and verified installation.

use super::download::{
    file_progress_percent, is_huggingface_url, DownloadState, DOWNLOAD_PROGRESS_INTERVAL,
};
use super::download_storage::{
    self as storage, DownloadError, ErrorKind, PartialFile, Result, Source,
};
use crate::transparency::{Category, Severity, TransparencyEmitter, TransparencyLogEntry};
use futures_util::StreamExt;
use reqwest::header::HeaderMap;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};
use tauri::AppHandle;

pub struct Progress {
    pub bytes: u64,
    pub total: u64,
    pub speed: f64,
    pub percent: f64,
    pub state: DownloadState,
}
impl Progress {
    pub fn phase(state: DownloadState, bytes: u64, total: u64) -> Self {
        Self {
            bytes,
            total,
            speed: 0.0,
            percent: file_progress_percent(bytes, total),
            state,
        }
    }
}

pub struct Prepared {
    pub source: Source,
    pub dest: PathBuf,
    pub xet: Option<super::xet::ParsedXetFile>,
}

fn log(
    app: Option<&AppHandle>,
    category: Category,
    severity: Severity,
    message: impl Into<String>,
) {
    let message = message.into();
    log::info!("{message}");
    if let Some(app) = app {
        let _ = app.emit_transparency_log(TransparencyLogEntry::new(
            category,
            severity,
            "model_download",
            message,
        ));
    }
}

fn header(headers: &HeaderMap, name: &str) -> Option<String> {
    headers.get(name)?.to_str().ok().map(str::to_string)
}

fn log_network(app: Option<&AppHandle>, url: &str, dest: &Path, action: &str) {
    let source = if super::download::is_huggingface_url(url) {
        "Hugging Face".to_string()
    } else {
        super::download::extract_domain(url)
    };
    let filename = dest.file_name().unwrap_or_default().to_string_lossy();
    if let Some(app) = app {
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(Category::Network, Severity::Info, "model_download",
                format!("{action} {source} for {filename}"))
                .with_details(serde_json::json!({ "url": url, "filename": filename })),
        );
    }
}

pub fn sha_header(value: &str) -> Option<String> {
    let value = value.trim().trim_matches('"');
    (value.len() == 64 && value.bytes().all(|c| c.is_ascii_hexdigit()))
        .then(|| value.to_ascii_lowercase())
}

fn strong_etag(value: &str) -> Option<String> {
    (value.starts_with('"') && value.ends_with('"') && !value.contains(['\r', '\n']))
        .then(|| value.to_string())
}

/// Change only the revision segment of an HF resolve URL. Query parameters
/// are retained; a redirect's signed CDN URL is never persisted as identity.
pub(super) fn pin_hf_revision(url: &str, commit: &str) -> Option<String> {
    if !is_huggingface_url(url)
        || commit.len() != 40
        || !commit.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return None;
    }
    let mut parsed = url::Url::parse(url).ok()?;
    let mut segments: Vec<_> = parsed.path().split('/').map(str::to_owned).collect();
    if segments.get(3).map(String::as_str) != Some("resolve") || segments.len() < 6 {
        return None;
    }
    segments[4] = commit.into();
    parsed.set_path(&segments.join("/"));
    Some(parsed.into())
}

pub(super) fn revision_key(url: &str) -> Option<String> {
    if !is_huggingface_url(url) {
        return None;
    }
    let parsed = url::Url::parse(url).ok()?;
    let segments: Vec<_> = parsed.path().split('/').collect();
    if segments.get(3) != Some(&"resolve") || segments.len() < 6 {
        return None;
    }
    Some(format!("{}/{}/{}", segments[1], segments[2], segments[4]))
}

pub(super) fn pinned_commit(source: &Source) -> Option<String> {
    let parsed = url::Url::parse(&source.request_url).ok()?;
    let commit = parsed.path().split('/').nth(4)?;
    pin_hf_revision(&source.url, commit)
        .filter(|url| url == &source.request_url)
        .map(|_| commit.to_string())
}

fn validate_saved_source(source: &Source) -> Result<()> {
    if source.request_url != source.url && pinned_commit(source).is_none() {
        return Err(DownloadError::new(
            ErrorKind::Source,
            "Saved download has an invalid pinned source URL. Its partial data was kept.",
        ));
    }
    Ok(())
}

fn validate_revision(source: &Source, revision: Option<&str>) -> Result<()> {
    if revision
        .zip(pinned_commit(source))
        .is_some_and(|(expected, saved)| expected != saved)
    {
        return Err(DownloadError::new(ErrorKind::Source, "Saved model shards refer to different repository revisions. They were kept and were not combined. Remove or rename the conflicting file/partial before restarting this model."));
    }
    Ok(())
}

fn apply_headers(source: &mut Source, headers: &HeaderMap, redirect: bool) {
    source.size = header(headers, "x-linked-size")
        .and_then(|s| s.parse().ok())
        .or_else(|| {
            (!redirect)
                .then(|| header(headers, "content-length").and_then(|s| s.parse().ok()))
                .flatten()
        })
        .or(source.size);
    let etag = header(headers, "x-linked-etag")
        .or_else(|| (!redirect).then(|| header(headers, "etag")).flatten());
    // An arbitrary HTTP ETag is opaque, even when it happens to be 64 hex
    // characters. HF's file/LFS metadata uses that shape for SHA-256.
    if source.sha256.is_none() && is_huggingface_url(&source.url) {
        source.sha256 = etag.as_deref().and_then(sha_header);
    }
    source.etag = etag.as_deref().and_then(strong_etag).or(source.etag.take());
    if let Some(commit) = header(headers, "x-repo-commit") {
        if let Some(pinned) = pin_hf_revision(&source.request_url, &commit) {
            source.request_url = pinned;
        }
    }
}

fn authenticated(request: reqwest::RequestBuilder, url: &str) -> reqwest::RequestBuilder {
    if is_huggingface_url(url) {
        if let Some(token) = crate::fs::model_registry::resolve_models().hf_token {
            return request.bearer_auth(token);
        }
    }
    request
}

pub async fn prepare(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    expected_sha: Option<&str>,
    cancel: &AtomicBool,
    app: Option<&AppHandle>,
) -> Result<Prepared> {
    prepare_at_revision(client, url, dest, expected_sha, None, cancel, app).await
}

pub(super) async fn prepare_at_revision(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    expected_sha: Option<&str>,
    revision: Option<&str>,
    cancel: &AtomicBool,
    app: Option<&AppHandle>,
) -> Result<Prepared> {
    storage::cancelled(cancel)?;
    let can_recover =
        expected_sha.is_none() || storage::saved_source(dest, url, expected_sha)?.is_some();
    if can_recover {
        storage::recover_install(dest, url, cancel, |_, _| {}).await?;
    }
    if storage::installed_matches(dest, url) && expected_sha.is_none() {
        let source = storage::installed_source(dest).unwrap();
        validate_saved_source(&source)?;
        validate_revision(&source, revision)?;
        return Ok(Prepared {
            source,
            dest: dest.into(),
            xet: None,
        });
    }
    let saved = storage::saved_source(dest, url, expected_sha)?.filter(|s| s.resumable());
    let mut source = saved.clone().unwrap_or_else(|| Source::new(url));
    validate_saved_source(&source)?;
    validate_revision(&source, revision)?;
    if saved.is_none() {
        log_network(app, url, dest, "Reaching out to check model download metadata at");
        if let Some(commit) = revision {
            source.request_url = pin_hf_revision(url, commit).unwrap_or_else(|| url.into());
        }
    }
    if let Some(sha) = expected_sha {
        source.sha256 = Some(sha.into());
    }
    if saved.is_none() {
        // The initial HF redirect carries the publisher's LFS hash/size and
        // commit. Following it first loses those headers.
        let metadata_client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("AgenticStory/0.1")
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| DownloadError::new(ErrorKind::Network, e.to_string()))?;
        let response = authenticated(
            metadata_client.head(&source.request_url),
            &source.request_url,
        )
        .send()
        .await;
        match response {
            Ok(response)
                if response.status().is_success() || response.status().is_redirection() =>
            {
                apply_headers(
                    &mut source,
                    response.headers(),
                    response.status().is_redirection(),
                );
            }
            Ok(_) | Err(_) => {}
        }
        if source.size.is_none() {
            if let Ok(response) = authenticated(
                client
                    .head(&source.request_url)
                    .timeout(Duration::from_secs(20)),
                &source.request_url,
            )
            .send()
            .await
            {
                if response.status().is_success() {
                    apply_headers(&mut source, response.headers(), false);
                }
            }
        }
    }
    storage::cancelled(cancel)?;
    validate_revision(&source, revision)?;
    if expected_sha
        .zip(source.etag.as_deref().and_then(sha_header))
        .is_some_and(|(expected, publisher)| expected != publisher)
    {
        return Err(DownloadError::new(ErrorKind::Integrity, "The publisher's file checksum differs from the requested story checksum. No model data was downloaded."));
    }
    let xet = if is_huggingface_url(&source.request_url) {
        log_network(app, &source.request_url, dest, "Reaching out to check model transfer metadata at");
        let token = crate::fs::model_registry::resolve_models().hf_token;
        match super::xet::probe_xet_fileinfo(client, &source.request_url, token.as_deref()).await {
            Ok(Some(info)) => {
                if source
                    .xet_hash
                    .as_ref()
                    .is_some_and(|hash| hash != &info.hash)
                    || source.size.is_some_and(|size| size != info.size)
                {
                    return Err(DownloadError::new(ErrorKind::Source, "The saved download's source changed. Its partial data was kept; choose the current model again to start a new download."));
                }
                source.xet_hash = Some(info.hash.clone());
                source.size = Some(info.size);
                Some(info)
            }
            Ok(None) => None,
            Err(e) => {
                log(
                    app,
                    Category::Network,
                    Severity::Warning,
                    format!("Xet probe unavailable; trying HTTP: {e}"),
                );
                None
            }
        }
    } else {
        None
    };
    if source.size.is_none() {
        log(app, Category::DiskRead, Severity::Warning, "Download size is unavailable. Free space will be checked as bytes arrive; the full requirement cannot be guaranteed in advance.");
    }
    if source.sha256.is_none() {
        log(app, Category::DiskRead, Severity::Warning, "No publisher SHA-256 is available for this download. Size and file structure will be checked; publisher checksum verification is unavailable.");
    }
    if storage::verify_existing(dest, &source, cancel).await? {
        log(
            app,
            Category::DiskRead,
            Severity::Info,
            "Verified the existing model file without downloading another copy",
        );
    }
    Ok(Prepared {
        source,
        dest: dest.into(),
        xet,
    })
}

/// Group selected files by actual volume, so shards and companions consume
/// one shared budget without requiring a second complete copy. Only the
/// currently owned legacy cache is credited as reclaimable temporary data.
pub fn preflight(files: &[Prepared], models: &Path) -> Result<()> {
    let mut volumes: BTreeMap<String, (PathBuf, u64, u64)> = BTreeMap::new();
    for prepared in files {
        if storage::installed_matches(&prepared.dest, &prepared.source.url) {
            continue;
        }
        let parent = prepared.dest.parent().unwrap();
        std::fs::create_dir_all(parent).map_err(|e| DownloadError::io(parent, e))?;
        let key = volume_key(parent)?;
        let legacy = super::xet::owned_legacy_cache(models, &prepared.source.url);
        let saved = storage::saved_bytes(&prepared.dest, &prepared.source)?;
        // Old sequential .part files have no block journal. They are imported
        // and checked before appending, with a final publisher hash required.
        let imported = if storage::read_checkpoint(&prepared.dest)?.is_none()
            && prepared.source.sha256.is_some()
            && (legacy.is_some()
                || std::fs::read_to_string(format!(
                    "{}.url",
                    storage::part_path(&prepared.dest).display()
                ))
                .ok()
                .as_deref()
                    == Some(&prepared.source.url))
        {
            storage::part_path(&prepared.dest)
                .metadata()
                .map_or(0, |m| m.len())
        } else {
            0
        };
        let remaining = prepared
            .source
            .size
            .unwrap_or(0)
            .saturating_sub(saved.max(imported));
        let volume = volumes.entry(key).or_insert((parent.into(), 0, 0));
        volume.1 = volume.1.saturating_add(remaining);
        if let Some(root) = legacy {
            // Only credit cache on the destination's volume.
            if volume_key(models)? == volume_key(parent)? {
                volume.2 = storage::legacy_bytes(Some(&root));
            }
        }
    }
    for (_, (path, remaining, reclaimable)) in volumes {
        let available = fs2::available_space(&path).map_err(|e| DownloadError::io(&path, e))?;
        storage::check_available(&path, available, remaining, reclaimable)?;
    }
    Ok(())
}

fn volume_key(path: &Path) -> Result<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(std::fs::metadata(path)
            .map_err(|e| DownloadError::io(path, e))?
            .dev()
            .to_string())
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        extern "system" {
            fn GetVolumePathNameW(path: *const u16, volume: *mut u16, length: u32) -> i32;
            fn GetVolumeNameForVolumeMountPointW(
                mount: *const u16,
                name: *mut u16,
                length: u32,
            ) -> i32;
        }
        let canonical = path
            .canonicalize()
            .map_err(|e| DownloadError::io(path, e))?;
        let wide: Vec<u16> = canonical.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut mount = vec![0u16; 32768];
        let mut name = vec![0u16; 32768];
        // SAFETY: NUL-terminated input and correctly sized writable buffers;
        // both APIs are synchronous and retain no pointers.
        unsafe {
            if GetVolumePathNameW(wide.as_ptr(), mount.as_mut_ptr(), mount.len() as u32) == 0 {
                return Err(DownloadError::io(path, std::io::Error::last_os_error()));
            }
            if GetVolumeNameForVolumeMountPointW(
                mount.as_ptr(),
                name.as_mut_ptr(),
                name.len() as u32,
            ) == 0
            {
                // Network shares have a mount path but may have no volume GUID.
                name = mount;
            }
        }
        let end = name.iter().position(|c| *c == 0).unwrap_or(name.len());
        Ok(String::from_utf16_lossy(&name[..end]).to_lowercase())
    }
    #[cfg(not(any(unix, windows)))]
    {
        Err(DownloadError::new(
            ErrorKind::Storage,
            "Cannot identify the download destination's volume",
        ))
    }
}

/// Keep emitting the current phase while metadata or disk scans are in flight.
pub async fn with_phase<T>(
    future: impl std::future::Future<Output = Result<T>>,
    cancel: &AtomicBool,
    mut emit: impl FnMut(),
) -> Result<T> {
    tokio::pin!(future);
    let mut interval = tokio::time::interval(DOWNLOAD_PROGRESS_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            value = &mut future => return value,
            _ = interval.tick() => { storage::cancelled(cancel)?; emit(); }
        }
    }
}

pub async fn run(
    client: &reqwest::Client,
    prepared: Prepared,
    models: &Path,
    cancel: &AtomicBool,
    app: Option<&AppHandle>,
    mut progress: impl FnMut(Progress),
) -> Result<()> {
    let Prepared { source, dest, xet } = prepared;
    if storage::installed_matches(&dest, &source.url) {
        cleanup_after_success(models, &dest, &source.url, app);
        return Ok(());
    }
    if storage::recover_install(&dest, &source.url, cancel, |done, total| {
        progress(Progress::phase(DownloadState::Verifying, done, total))
    })
    .await?
    {
        cleanup_after_success(models, &dest, &source.url, app);
        return Ok(());
    }
    prepare_attempt(models, &dest, &source.url)?;
    let legacy = super::xet::owned_legacy_cache(models, &source.url);
    let reclaimable_legacy =
        if legacy.is_some() && volume_key(dest.parent().unwrap())? == volume_key(models)? {
            legacy.clone()
        } else {
            None
        };
    let total = source.size.unwrap_or(0);
    let resume_started = Instant::now();
    let mut partial = with_phase(
        PartialFile::open(&dest, source, reclaimable_legacy, legacy.is_some(), cancel),
        cancel,
        || progress(Progress::phase(DownloadState::Queued, 0, total)),
    )
    .await?;
    log(
        app,
        Category::DiskRead,
        Severity::Info,
        format!(
            "Resume preparation: {} bytes retained, {} bytes reread, {:.2}s checking local data",
            partial.written,
            partial.resume_scanned_bytes,
            resume_started.elapsed().as_secs_f64()
        ),
    );
    partial.check_space()?;
    let complete = partial
        .source()
        .size
        .is_some_and(|size| size == partial.written);
    if !complete {
        log_network(app, &partial.source().url, &dest, "Reaching out to download model data from");
        let result = if let Some(info) = xet {
            log(
                app,
                Category::System,
                Severity::Info,
                "Downloading model through Xet into the resumable model file",
            );
            let token = crate::fs::model_registry::resolve_models().hf_token;
            match super::xet::download_into(
                &info,
                token.as_deref(),
                &mut partial,
                cancel,
                &models.join(".xet-cache"),
                legacy.as_deref(),
                |bytes, total, speed, percent| {
                    progress(Progress {
                        bytes,
                        total,
                        speed,
                        percent,
                        state: DownloadState::Downloading,
                    })
                },
            )
            .await
            {
                Err(e) if e.kind == ErrorKind::Network => {
                    log(
                        app,
                        Category::Network,
                        Severity::Warning,
                        format!(
                            "Xet network request failed; continuing saved bytes with HTTP: {e}"
                        ),
                    );
                    http_into(client, &mut partial, cancel, &mut progress).await
                }
                other => other,
            }
        } else {
            http_into(client, &mut partial, cancel, &mut progress).await
        };
        if let Err(e) = result {
            return Err(partial.interrupted(e).await);
        }
        log_network(app, &partial.source().url, &dest, "Reached out and downloaded model data from");
    }
    log(
        app,
        Category::DiskRead,
        Severity::Info,
        format!("Verifying downloaded file {}", dest.display()),
    );
    if let Err(error) = partial
        .verify_and_promote(cancel, |done, total| {
            progress(Progress::phase(DownloadState::Verifying, done, total))
        })
        .await
    {
        if error.kind == ErrorKind::Integrity {
            // Never feed the same suspect cache into a subsequent repair.
            super::xet::cleanup_download_cache(models, &partial.source().url);
            log(app, Category::DiskWrite, Severity::Warning, "Rejected download remains uninstalled; cached chunks were invalidated before retry");
        }
        return Err(error);
    }
    // All transport futures have ended; the legacy adapter never writes.
    cleanup_after_success(models, &dest, &partial.source().url, app);
    Ok(())
}

fn cleanup_after_success(models: &Path, dest: &Path, url: &str, app: Option<&AppHandle>) {
    let sidecars = storage::cleanup_sidecars(dest);
    let cache = super::xet::cleanup_download_cache(models, url);
    let owner = clear_partial_owner(models, dest);
    log(
        app,
        Category::DiskWrite,
        if sidecars && cache && owner {
            Severity::Info
        } else {
            Severity::Warning
        },
        if sidecars && cache && owner {
            "Model verified and installed; temporary download data cleaned"
        } else {
            "Model verified and installed. Temporary cleanup is pending and will be retried on the next download request."
        },
    );
}

#[derive(serde::Serialize, serde::Deserialize)]
struct PartialOwner {
    url: String,
    /// Relative to `models/` (`fs/stored_path.rs`); older files hold an
    /// absolute path, which `rebase` re-points at the current folder.
    destination: PathBuf,
}

pub fn prepare_attempt(models: &Path, dest: &Path, url: &str) -> Result<()> {
    super::xet::prepare_download_cache(models, url)
        .map_err(|e| DownloadError::new(ErrorKind::Storage, e))?;
    prepare_partial_owner(models, dest, url)
}

fn prepare_partial_owner(models: &Path, dest: &Path, url: &str) -> Result<()> {
    let path = models.join(".download-partial.json");
    if let Ok(bytes) = std::fs::read(&path) {
        if let Ok(mut previous) = serde_json::from_slice::<PartialOwner>(&bytes) {
            // The destination of an unfinished download doesn't exist yet, so
            // rebase via its `.part` file (which does) and drop the suffix.
            use crate::fs::stored_path::{rebase, resolve};
            let part = storage::part_path(&previous.destination);
            let stored = match rebase(&part.to_string_lossy(), models).strip_suffix(".part") {
                Some(dest) if Path::new(dest).is_relative() => dest.to_string(),
                _ => rebase(&previous.destination.to_string_lossy(), models),
            };
            previous.destination = resolve(&stored, models);
            if previous.destination != dest || previous.url != url {
                // Only delete sidecars belonging to a destination within the
                // model tree; never trust an arbitrary persisted absolute path.
                if previous
                    .destination
                    .parent()
                    .and_then(|p| p.canonicalize().ok())
                    .zip(models.canonicalize().ok())
                    .is_some_and(|(parent, root)| parent.starts_with(root))
                {
                    for file in [
                        storage::part_path(&previous.destination),
                        storage::checkpoint_path(&previous.destination),
                        PathBuf::from(format!(
                            "{}.url",
                            storage::part_path(&previous.destination).display()
                        )),
                    ] {
                        match std::fs::remove_file(&file) {
                            Ok(()) => {}
                            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                            Err(e) => return Err(DownloadError::io(&file, e)),
                        }
                    }
                }
            }
        }
    }
    super::download_resume::write_json(
        &path,
        &PartialOwner {
            url: url.into(),
            destination: crate::fs::stored_path::to_stored(dest, models).into(),
        },
    )
    .map_err(|e| {
        DownloadError::new(
            ErrorKind::Storage,
            format!("Cannot record active partial download: {e}"),
        )
    })
}

fn clear_partial_owner(models: &Path, dest: &Path) -> bool {
    let path = models.join(".download-partial.json");
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return true,
        Err(e) => {
            log::warn!("Download owner cleanup pending: {e}");
            return false;
        }
    };
    let owner = match serde_json::from_slice::<PartialOwner>(&bytes) {
        Ok(owner) => owner,
        Err(e) => {
            log::warn!("Download owner cleanup pending: {e}");
            return false;
        }
    };
    if owner.destination == dest {
        if let Err(e) = std::fs::remove_file(path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                log::warn!("Download owner cleanup pending: {e}");
                return false;
            }
        }
    }
    true
}

fn parse_content_range(value: &str) -> Option<(u64, u64, u64)> {
    let (range, total) = value.strip_prefix("bytes ")?.split_once('/')?;
    let (start, end) = range.split_once('-')?;
    let (start, end, total) = (start.parse().ok()?, end.parse().ok()?, total.parse().ok()?);
    (start <= end && end < total).then_some((start, end, total))
}

pub async fn http_into(
    client: &reqwest::Client,
    partial: &mut PartialFile,
    cancel: &AtomicBool,
    mut progress: impl FnMut(Progress),
) -> Result<()> {
    storage::cancelled(cancel)?;
    let mut offset = partial.written;
    let source = partial.source().clone();
    let mut request = authenticated(client.get(&source.request_url), &source.request_url)
        .header("Accept-Encoding", "identity");
    if offset > 0 {
        request = request.header("Range", format!("bytes={offset}-"));
        if let Some(etag) = &source.etag {
            request = request.header("If-Range", etag);
        }
    } else if let Some(etag) = &source.etag {
        request = request.header("If-Match", etag);
    }
    let response = with_phase(
        async {
            request.send().await.map_err(|e| {
                DownloadError::new(ErrorKind::Network, format!("HTTP request failed: {e}"))
            })
        },
        cancel,
        || {
            progress(Progress::phase(
                DownloadState::Downloading,
                offset,
                source.size.unwrap_or(0),
            ))
        },
    )
    .await?;
    let status = response.status();
    let response_etag = header(response.headers(), "etag")
        .as_deref()
        .and_then(strong_etag);
    let mut updated = source.clone();
    if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
        let total = header(response.headers(), "content-range")
            .and_then(|s| s.strip_prefix("bytes */")?.parse::<u64>().ok());
        if total == Some(offset)
            && source.size.is_none_or(|size| size == offset)
            && source.resumable()
            && !source
                .etag
                .as_ref()
                .zip(response_etag.as_ref())
                .is_some_and(|(a, b)| a != b)
        {
            updated.size = Some(offset);
            partial.update_source(updated)?;
            return Ok(());
        }
        return Err(DownloadError::new(
            ErrorKind::Source,
            "Server rejected the saved download range. The partial download was kept.",
        ));
    }
    if status == reqwest::StatusCode::PARTIAL_CONTENT {
        let (start, end, total) = header(response.headers(), "content-range")
            .as_deref()
            .and_then(parse_content_range)
            .ok_or_else(|| {
                DownloadError::new(
                    ErrorKind::Source,
                    "Server returned an invalid Content-Range; saved bytes were kept.",
                )
            })?;
        if start != offset
            || end + 1 != total
            || response
                .content_length()
                .is_some_and(|n| n != end - start + 1)
            || source.size.is_some_and(|n| n != total)
            || source
                .etag
                .as_ref()
                .zip(response_etag.as_ref())
                .is_some_and(|(a, b)| a != b)
        {
            return Err(DownloadError::new(ErrorKind::Source, "Server returned bytes for a different file or range. The partial download was kept."));
        }
        updated.size = Some(total);
    } else if status == reqwest::StatusCode::OK {
        if source
            .etag
            .as_ref()
            .zip(response_etag.as_ref())
            .is_some_and(|(a, b)| a != b)
        {
            return Err(DownloadError::new(ErrorKind::Source, "The remote file changed. The saved download was kept; its bytes were not mixed with the new file."));
        }
        if source
            .size
            .zip(response.content_length())
            .is_some_and(|(a, b)| a != b)
        {
            return Err(DownloadError::new(
                ErrorKind::Source,
                "The remote file size changed. The partial download was kept.",
            ));
        }
        updated.size = response.content_length().or(source.size);
        // Range ignored: restarting the same entity is safe and reuses the
        // same allocation. Check the full requirement BEFORE truncating.
        if offset > 0 {
            storage::check_available(
                partial.path.parent().unwrap(),
                fs2::available_space(partial.path.parent().unwrap())
                    .map_err(|e| DownloadError::io(&partial.path, e))?
                    .saturating_add(offset),
                updated.size.unwrap_or(0),
                0,
            )?;
            partial.reset().await?;
            offset = 0;
        }
    } else if status == reqwest::StatusCode::FORBIDDEN && is_huggingface_url(&source.url) {
        return Err(DownloadError::new(
            ErrorKind::Network,
            super::xet::hf_anonymous_403_hint(),
        ));
    } else {
        return Err(DownloadError::new(
            ErrorKind::Network,
            format!(
                "HTTP {}: {}",
                status.as_u16(),
                status.canonical_reason().unwrap_or("Download failed")
            ),
        ));
    }
    if updated.etag.is_none() {
        updated.etag = response_etag;
    }
    if updated.sha256.is_none() && is_huggingface_url(&updated.url) {
        updated.sha256 = updated.etag.as_deref().and_then(sha_header);
    }
    partial.update_source(updated)?;
    partial.check_space()?;
    let mut stream = response.bytes_stream();
    let mut interval = tokio::time::interval(DOWNLOAD_PROGRESS_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut gauge = super::download::SpeedGauge::new(offset);
    let mut received = offset;
    let mut last_space = Instant::now();
    loop {
        let chunk = tokio::select! {
            _ = interval.tick() => {
                storage::cancelled(cancel)?;
                if last_space.elapsed() >= Duration::from_secs(1) { partial.check_space()?; last_space = Instant::now(); }
                progress(Progress { bytes: received, total: partial.source().size.unwrap_or(0), speed: gauge.sample(received),
                    percent: file_progress_percent(received, partial.source().size.unwrap_or(0)), state: DownloadState::Downloading });
                continue;
            }
            chunk = stream.next() => match chunk { Some(chunk) => chunk, None => break },
        };
        let chunk = chunk.map_err(|e| {
            DownloadError::new(ErrorKind::Network, format!("Download interrupted: {e}"))
        })?;
        received += chunk.len() as u64;
        let total = partial.source().size.unwrap_or(0);
        let write = partial.write(&chunk, cancel);
        tokio::pin!(write);
        loop {
            tokio::select! {
                result = &mut write => { result?; break; }
                _ = interval.tick() => {
                    progress(Progress { bytes: received, total, speed: gauge.sample(received),
                        percent: file_progress_percent(received, total), state: DownloadState::Downloading });
                }
            }
        }
    }
    partial.save().await?;
    if partial
        .source()
        .size
        .is_some_and(|size| size != partial.written)
    {
        return Err(DownloadError::new(
            ErrorKind::Network,
            "Connection ended before the complete file arrived. Resume to continue.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn server(
        responses: Vec<(&'static str, String)>,
    ) -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model.bin", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            for (expected, response) in responses {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    request.push(socket.read_u8().await.unwrap());
                }
                let request = String::from_utf8(request).unwrap().to_lowercase();
                assert!(
                    request.contains(expected),
                    "request {request:?} must contain {expected:?}"
                );
                socket.write_all(response.as_bytes()).await.unwrap();
            }
        });
        (url, task)
    }

    fn source(url: &str) -> Source {
        let mut source = Source::new(url);
        source.size = Some(10);
        source.sha256 = Some(crate::analysis::download::hex_bytes(&Sha256::digest(b"abcdefghij")));
        source.etag = Some("\"fixture\"".into());
        source
    }

    async fn prefix(dest: &Path, source: Source, cancel: &AtomicBool) -> PartialFile {
        let mut part = PartialFile::open(dest, source, None, false, cancel)
            .await
            .unwrap();
        part.write(b"abc", cancel).await.unwrap();
        part.save().await.unwrap();
        part
    }

    #[tokio::test]
    async fn http_rejects_wrong_ranges_and_changed_entities_without_touching_saved_bytes() {
        for headers in [
            "Content-Range: bytes 4-9/10\r\nContent-Length: 6\r\nETag: \"fixture\"",
            "Content-Range: bytes 3-9/11\r\nContent-Length: 7\r\nETag: \"fixture\"",
            "Content-Range: bytes 3-9/10\r\nContent-Length: 7\r\nETag: \"changed\"",
            "Content-Range: bytes 3-8/10\r\nContent-Length: 6\r\nETag: \"fixture\"",
        ] {
            let (url, task) = server(vec![(
                "if-range: \"fixture\"",
                format!("HTTP/1.1 206 Partial Content\r\n{headers}\r\n\r\n"),
            )])
            .await;
            let dir = tempfile::tempdir().unwrap();
            let dest = dir.path().join("model.bin");
            let cancel = AtomicBool::new(false);
            let mut partial = prefix(&dest, source(&url), &cancel).await;
            let error = http_into(&reqwest::Client::new(), &mut partial, &cancel, |_| {})
                .await
                .unwrap_err();
            assert_eq!(error.kind, ErrorKind::Source);
            assert_eq!(std::fs::read(storage::part_path(&dest)).unwrap(), b"abc");
            assert!(!dest.exists());
            task.await.unwrap();
        }
    }

    #[tokio::test]
    async fn ignored_range_restarts_in_the_same_partial_and_verifies_before_installing() {
        let (url, task) = server(vec![(
            "range: bytes=3-",
            "HTTP/1.1 200 OK\r\nContent-Length: 10\r\nETag: \"fixture\"\r\n\r\nabcdefghij".into(),
        )])
        .await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let cancel = AtomicBool::new(false);
        let mut partial = prefix(&dest, source(&url), &cancel).await;
        http_into(&reqwest::Client::new(), &mut partial, &cancel, |_| {})
            .await
            .unwrap();
        assert!(!dest.exists(), "EOF alone cannot install the model");
        partial
            .verify_and_promote(&cancel, |_, _| {})
            .await
            .unwrap();
        assert_eq!(std::fs::read(dest).unwrap(), b"abcdefghij");
        task.await.unwrap();
    }

    #[tokio::test]
    async fn http_416_accepts_only_an_exact_complete_saved_file() {
        let (url, task) = server(vec![("range: bytes=10-", "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */10\r\nContent-Length: 0\r\n\r\n".into())]).await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let cancel = AtomicBool::new(false);
        let mut partial = PartialFile::open(&dest, source(&url), None, false, &cancel)
            .await
            .unwrap();
        partial.write(b"abcdefghij", &cancel).await.unwrap();
        partial.save().await.unwrap();
        http_into(&reqwest::Client::new(), &mut partial, &cancel, |_| {})
            .await
            .unwrap();
        assert!(!dest.exists());
        partial
            .verify_and_promote(&cancel, |_, _| {})
            .await
            .unwrap();
        task.await.unwrap();
    }

    #[tokio::test]
    async fn real_metadata_preflight_stops_an_oversized_file_before_requesting_its_body() {
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nETag: \"fixture\"\r\n\r\n",
            u64::MAX
        );
        let (url, task) = server(vec![("head /model.bin", response)]).await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let cancel = AtomicBool::new(false);
        let prepared = prepare(&reqwest::Client::new(), &url, &dest, None, &cancel, None)
            .await
            .unwrap();
        assert_eq!(prepared.source.size, Some(u64::MAX));
        assert_eq!(
            preflight(&[prepared], dir.path()).unwrap_err().kind,
            ErrorKind::Storage
        );
        assert!(!storage::part_path(&dest).exists());
        task.await.unwrap();
    }

    #[tokio::test]
    async fn completed_shards_cannot_bypass_the_shared_revision_check() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("model.bin");
        let url = "https://huggingface.co/org/repo/resolve/main/model.bin";
        let cancel = AtomicBool::new(false);
        let mut source = source(url);
        source.request_url = pin_hf_revision(url, &"a".repeat(40)).unwrap();
        let mut partial = PartialFile::open(&dest, source, None, false, &cancel)
            .await
            .unwrap();
        partial.write(b"abcdefghij", &cancel).await.unwrap();
        partial
            .verify_and_promote(&cancel, |_, _| {})
            .await
            .unwrap();
        assert!(storage::installed_matches(&dest, url));
        let result = prepare_at_revision(
            &reqwest::Client::new(),
            url,
            &dest,
            None,
            Some(&"b".repeat(40)),
            &cancel,
            None,
        )
        .await;
        assert!(matches!(
            result,
            Err(DownloadError {
                kind: ErrorKind::Source,
                ..
            })
        ));
        assert_eq!(std::fs::read(&dest).unwrap(), b"abcdefghij");
    }

    #[test]
    fn hf_headers_keep_the_publisher_hash_size_and_pinned_revision() {
        let mut source = Source::new(
            "https://huggingface.co/org/repo/resolve/main/sub/model.gguf?download=true",
        );
        let sha = "a".repeat(64);
        let commit = "b".repeat(40);
        let mut headers = HeaderMap::new();
        headers.insert("x-linked-etag", format!("\"{sha}\"").parse().unwrap());
        headers.insert("x-linked-size", "100000000000".parse().unwrap());
        headers.insert("x-repo-commit", commit.parse().unwrap());
        headers.insert("content-length", "0".parse().unwrap());
        apply_headers(&mut source, &headers, true);
        assert_eq!(source.sha256.as_deref(), Some(sha.as_str()));
        assert_eq!(source.size, Some(100_000_000_000));
        assert!(source
            .request_url
            .contains(&format!("/resolve/{commit}/sub/model.gguf?download=true")));
        assert!(validate_saved_source(&source).is_ok());
        assert!(sha_header("W/\"abc\"").is_none());
        source.request_url = "https://unrelated.example.com/secrets".into();
        assert_eq!(
            validate_saved_source(&source).unwrap_err().kind,
            ErrorKind::Source
        );
    }

    #[test]
    fn generic_http_etag_is_not_mistaken_for_a_publisher_checksum() {
        let mut source = Source::new("https://example.com/model.bin");
        let mut headers = HeaderMap::new();
        let etag = format!("\"{}\"", "a".repeat(64));
        headers.insert("etag", etag.parse().unwrap());
        headers.insert("content-length", "42".parse().unwrap());
        apply_headers(&mut source, &headers, false);
        assert_eq!(source.size, Some(42));
        assert_eq!(source.etag.as_deref(), Some(etag.as_str()));
        assert!(source.sha256.is_none());
        assert!(source.resumable());
    }

    #[test]
    fn shard_sources_are_saved_before_transfer_and_reuse_the_same_commit() {
        let dir = tempfile::tempdir().unwrap();
        let mut first = source("https://huggingface.co/org/repo/resolve/main/part1.gguf");
        let commit = "c".repeat(40);
        first.request_url = pin_hf_revision(&first.url, &commit).unwrap();
        let second_url = "https://huggingface.co/org/repo/resolve/main/part2.gguf";
        let mut second = source(second_url);
        second.request_url = pin_hf_revision(second_url, &pinned_commit(&first).unwrap()).unwrap();
        assert_eq!(revision_key(&first.url), revision_key(second_url));
        let dest = dir.path().join("part2.gguf");
        storage::record_source(&dest, &second).unwrap();
        assert!(!storage::part_path(&dest).exists());
        let restored = storage::saved_source(&dest, second_url, None)
            .unwrap()
            .unwrap();
        assert_eq!(restored, second);
    }

    #[test]
    fn changing_download_reclaims_only_the_previous_partial_never_installed_files() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first.bin");
        let next = dir.path().join("next.bin");
        let installed = dir.path().join("installed.bin");
        std::fs::write(&installed, b"keep this model").unwrap();
        prepare_attempt(dir.path(), &first, "https://example.com/first").unwrap();
        std::fs::write(storage::part_path(&first), b"old partial").unwrap();
        prepare_attempt(dir.path(), &next, "https://example.com/next").unwrap();
        assert!(!storage::part_path(&first).exists());
        assert_eq!(std::fs::read(installed).unwrap(), b"keep this model");
    }
}
