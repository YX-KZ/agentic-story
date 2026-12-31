//! Crash breadcrumbs: "which file was the app reading when it died?"
//!
//! Several operations hand an untrusted file to native code that runs inside
//! this process (image decoding for the CLIP index and the VLM, EXIF/XMP
//! scanning, ONNX model loads) or to the engine process (GGUF loads), and
//! story compilation runs on the webview thread. A malformed file in any of
//! them can take the whole app down with no error dialog and no log line —
//! and the next Play repeats it, because nothing remembers which file it was.
//!
//! The breadcrumb is a tiny JSON file, `logs/in_progress.json`, that lists
//! the operations in flight. [`begin`] appends an entry and rewrites the file;
//! dropping the returned [`Guard`] removes it. A clean operation leaves no
//! trace. If the process dies mid-operation the file survives, and the next
//! launch reads it ([`init`]), reports it through [`last_stop`], and the
//! launcher offers to skip those files from now on.
//!
//! The skip list, `userdata/skip_files.json`, is consulted by media discovery
//! (so neither the CLIP index nor the VLM pass decodes a skipped image again)
//! and by the model loaders (a skipped model refuses to load with a message
//! naming the Settings list that un-skips it). Both files are plain JSON the
//! user can read and delete; neither ever leaves the machine.
//!
//! Cost: one small file write per `begin`/drop pair. Indexing 10k images is
//! ~20k writes of a few hundred bytes — a couple of seconds in total, paid
//! once per new folder. Writes are plain (not atomic): a torn file is read as
//! "the app stopped, but the file in question is unknown" rather than losing
//! the signal, and it is never a source of truth for anything else.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

/// File under the logs directory that lists operations in flight.
pub const IN_PROGRESS_FILE: &str = "in_progress.json";
/// File under `userdata/` that lists files the user chose to skip.
pub const SKIP_LIST_FILE: &str = "skip_files.json";

const IN_PROGRESS_VERSION: u32 = 1;
const SKIP_LIST_VERSION: u32 = 1;

/// One operation that was in flight.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Breadcrumb {
    /// What the app was doing: `decode`, `metadata`, `probe`, `video`,
    /// `model_load`, `story_compile`.
    pub kind: String,
    /// The file involved, as an absolute path.
    pub path: String,
    /// Unix seconds when the operation started.
    pub started_at: u64,
}

/// What the previous run left behind, if anything.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct LastStop {
    /// Operations that were in flight when the previous process ended.
    pub crumbs: Vec<Breadcrumb>,
    /// The breadcrumb file existed but could not be parsed (torn write):
    /// the app did stop mid-operation, but the file is unknown.
    pub unreadable: bool,
}

impl LastStop {
    pub fn is_empty(&self) -> bool {
        self.crumbs.is_empty() && !self.unreadable
    }
}

#[derive(Serialize, Deserialize)]
struct InProgressFile {
    version: u32,
    active: Vec<Breadcrumb>,
}

#[derive(Serialize, Deserialize)]
struct SkipListFile {
    version: u32,
    paths: Vec<String>,
}

/// The breadcrumb store for one app instance. The process-wide one lives in
/// [`STORE`]; tests build their own over a temp dir.
pub struct Store {
    in_progress_path: PathBuf,
    skip_list_path: PathBuf,
    /// The user folder (parent of `userdata/`). Skip-list entries inside it
    /// are stored relative to it (`stored_path.rs`), so a moved folder keeps
    /// skipping the same files.
    root: PathBuf,
    inner: Mutex<Inner>,
}

struct Inner {
    next_id: u64,
    active: Vec<(u64, Breadcrumb)>,
    skipped: Vec<String>,
}

/// Removes its breadcrumb when dropped — including on panic unwind, so a
/// decoder that panics (an error, not a crash) leaves nothing behind.
pub struct Guard<'a> {
    store: &'a Store,
    id: u64,
}

impl Drop for Guard<'_> {
    fn drop(&mut self) {
        self.store.end(self.id);
    }
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Absolute, forward-slash-free comparison key for a path. Canonicalizes when
/// the file exists so a symlinked content folder matches either spelling.
fn path_key(path: &Path) -> String {
    let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    canonical.display().to_string()
}

impl Store {
    /// Open the store, collecting whatever the previous run left in the
    /// breadcrumb file (then deleting it) and loading the skip list.
    pub fn open(logs_dir: &Path, userdata_dir: &Path) -> (Store, LastStop) {
        let in_progress_path = logs_dir.join(IN_PROGRESS_FILE);
        let skip_list_path = userdata_dir.join(SKIP_LIST_FILE);

        let last_stop = match std::fs::read_to_string(&in_progress_path) {
            Ok(text) => match serde_json::from_str::<InProgressFile>(&text) {
                Ok(file) => LastStop { crumbs: file.active, unreadable: false },
                Err(_) => LastStop { crumbs: Vec::new(), unreadable: true },
            },
            Err(_) => LastStop::default(),
        };
        if !last_stop.is_empty() {
            let _ = std::fs::remove_file(&in_progress_path);
        }

        let root = userdata_dir.parent().unwrap_or(userdata_dir).to_path_buf();
        // Entries written as absolute paths (before relative storage, or under
        // the folder's old location) are re-pointed at this folder on load.
        let mut skipped: Vec<String> = Vec::new();
        if let Ok(text) = std::fs::read_to_string(&skip_list_path) {
            let paths = serde_json::from_str::<SkipListFile>(&text)
                .map(|f| f.paths)
                .unwrap_or_default();
            for p in paths {
                let p = super::stored_path::rebase(&p, &root);
                if !skipped.contains(&p) {
                    skipped.push(p);
                }
            }
        }

        let store = Store {
            in_progress_path,
            skip_list_path,
            root,
            inner: Mutex::new(Inner { next_id: 1, active: Vec::new(), skipped }),
        };
        (store, last_stop)
    }

    /// Record that `kind` is starting on `path`. Drop the guard when done.
    pub fn begin(&self, kind: &str, path: &Path) -> Guard<'_> {
        let id = self.begin_raw(kind, path);
        Guard { store: self, id }
    }

    /// Guard-less form for callers that cannot hold a borrow across an await
    /// or an IPC round trip (the story compiler in the webview). Pair with
    /// [`Store::end`].
    pub fn begin_raw(&self, kind: &str, path: &Path) -> u64 {
        let crumb = Breadcrumb {
            kind: kind.to_string(),
            path: path.display().to_string(),
            started_at: now_secs(),
        };
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let id = inner.next_id;
        inner.next_id += 1;
        inner.active.push((id, crumb));
        self.write_in_progress(&inner);
        id
    }

    /// Remove a breadcrumb by id. Unknown ids are ignored.
    pub fn end(&self, id: u64) {
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let before = inner.active.len();
        inner.active.retain(|(i, _)| *i != id);
        if inner.active.len() != before {
            self.write_in_progress(&inner);
        }
    }

    fn write_in_progress(&self, inner: &Inner) {
        if inner.active.is_empty() {
            let _ = std::fs::remove_file(&self.in_progress_path);
            return;
        }
        let file = InProgressFile {
            version: IN_PROGRESS_VERSION,
            active: inner.active.iter().map(|(_, c)| c.clone()).collect(),
        };
        if let Some(parent) = self.in_progress_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(text) = serde_json::to_string(&file) {
            if let Err(e) = std::fs::write(&self.in_progress_path, text) {
                log::warn!("breadcrumb: could not write {}: {e}", self.in_progress_path.display());
            }
        }
    }

    /// Operations currently in flight (for tests and diagnostics).
    pub fn active(&self) -> Vec<Breadcrumb> {
        let inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        inner.active.iter().map(|(_, c)| c.clone()).collect()
    }

    /// Whether the user asked to skip this file.
    pub fn is_skipped(&self, path: &Path) -> bool {
        let inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if inner.skipped.is_empty() {
            return false;
        }
        let stored = super::stored_path::to_stored(path, &self.root);
        let key = path_key(path);
        inner.skipped.iter().any(|s| *s == stored || *s == key)
    }

    /// The skip list as stored.
    pub fn skipped(&self) -> Vec<String> {
        let inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        inner.skipped.clone()
    }

    /// Add paths to the skip list (deduplicated) and persist it.
    pub fn add_skipped(&self, paths: &[String]) -> Result<Vec<String>, String> {
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        for p in paths {
            let p = p.trim();
            if p.is_empty() {
                continue;
            }
            let p = super::stored_path::rebase(p, &self.root);
            if inner.skipped.contains(&p) {
                continue;
            }
            inner.skipped.push(p);
        }
        self.write_skip_list(&inner)?;
        Ok(inner.skipped.clone())
    }

    /// Remove one path from the skip list and persist it.
    pub fn remove_skipped(&self, path: &str) -> Result<Vec<String>, String> {
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let stored = super::stored_path::rebase(path, &self.root);
        inner.skipped.retain(|s| *s != stored && s != path);
        self.write_skip_list(&inner)?;
        Ok(inner.skipped.clone())
    }

    fn write_skip_list(&self, inner: &Inner) -> Result<(), String> {
        if let Some(parent) = self.skip_list_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let file = SkipListFile { version: SKIP_LIST_VERSION, paths: inner.skipped.clone() };
        let text = serde_json::to_string_pretty(&file).map_err(|e| e.to_string())?;
        super::write_atomic_str(&self.skip_list_path, &text).map_err(|e| {
            format!("Could not write {}: {e}", self.skip_list_path.display())
        })
    }

    /// Where the skip list lives (for the Transparency Pane row).
    pub fn skip_list_path(&self) -> &Path {
        &self.skip_list_path
    }
}

// ─── Process-wide instance ──────────────────────────────────────────────

static STORE: OnceLock<Store> = OnceLock::new();
static LAST_STOP: OnceLock<LastStop> = OnceLock::new();

/// Open the process-wide store. Call once at startup, before any decode or
/// model load. Returns what the previous run left behind.
pub fn init(logs_dir: &Path, userdata_dir: &Path) -> LastStop {
    let (store, last) = Store::open(logs_dir, userdata_dir);
    let _ = STORE.set(store);
    let _ = LAST_STOP.set(last.clone());
    last
}

fn store() -> Option<&'static Store> {
    STORE.get()
}

/// What the previous run left behind (empty when [`init`] never ran).
pub fn last_stop() -> LastStop {
    LAST_STOP.get().cloned().unwrap_or_default()
}

static LAST_STOP_TAKEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// [`last_stop`], handed out once per process: the launcher asks on every
/// mount (it remounts after each story), and the dialog must not come back.
pub fn take_last_stop() -> LastStop {
    if LAST_STOP_TAKEN.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return LastStop::default();
    }
    last_stop()
}

/// Record an operation on the process-wide store. A no-op guard when the
/// store was never initialized (tests that exercise decoders directly).
pub fn begin(kind: &str, path: &Path) -> Option<Guard<'static>> {
    store().map(|s| s.begin(kind, path))
}

/// Guard-less begin on the process-wide store; `0` when uninitialized.
pub fn begin_raw(kind: &str, path: &Path) -> u64 {
    store().map(|s| s.begin_raw(kind, path)).unwrap_or(0)
}

/// End a guard-less breadcrumb on the process-wide store.
pub fn end(id: u64) {
    if let Some(s) = store() {
        s.end(id);
    }
}

/// Whether the user asked to skip this file (false when uninitialized).
pub fn is_skipped(path: &Path) -> bool {
    store().is_some_and(|s| s.is_skipped(path))
}

/// The user-facing reason a skipped file is refused.
pub fn skipped_message(path: &Path) -> String {
    format!(
        "{} is on the skip list (the app stopped while reading it once). \
         Remove it under Settings → Data → Skipped files to try again.",
        path.display()
    )
}

pub fn skipped() -> Vec<String> {
    store().map(|s| s.skipped()).unwrap_or_default()
}

pub fn add_skipped(paths: &[String]) -> Result<Vec<String>, String> {
    store()
        .ok_or_else(|| "Breadcrumb store not initialized".to_string())?
        .add_skipped(paths)
}

pub fn remove_skipped(path: &str) -> Result<Vec<String>, String> {
    store()
        .ok_or_else(|| "Breadcrumb store not initialized".to_string())?
        .remove_skipped(path)
}

pub fn skip_list_path() -> Option<PathBuf> {
    store().map(|s| s.skip_list_path().to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dirs(tag: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!(
            "agentic_breadcrumb_{tag}_{}_{}",
            std::process::id(),
            now_secs()
        ));
        let logs = base.join("logs");
        let userdata = base.join("userdata");
        std::fs::create_dir_all(&logs).unwrap();
        std::fs::create_dir_all(&userdata).unwrap();
        (logs, userdata)
    }

    #[test]
    fn clean_operation_leaves_no_file() {
        let (logs, userdata) = temp_dirs("clean");
        let (store, last) = Store::open(&logs, &userdata);
        assert!(last.is_empty());
        {
            let _g = store.begin("decode", Path::new("/photos/a.jpg"));
            assert!(logs.join(IN_PROGRESS_FILE).exists());
            assert_eq!(store.active().len(), 1);
        }
        assert!(!logs.join(IN_PROGRESS_FILE).exists());
        assert!(store.active().is_empty());
        let _ = std::fs::remove_dir_all(logs.parent().unwrap());
    }

    #[test]
    fn surviving_file_is_reported_once_and_removed() {
        let (logs, userdata) = temp_dirs("survive");
        {
            let (store, _) = Store::open(&logs, &userdata);
            let _a = store.begin("decode", Path::new("/photos/a.jpg"));
            let _b = store.begin("model_load", Path::new("/models/m.gguf"));
            // Simulate a crash: forget the guards without running Drop.
            std::mem::forget(_a);
            std::mem::forget(_b);
        }
        let (_store, last) = Store::open(&logs, &userdata);
        assert!(!last.unreadable);
        let kinds: Vec<&str> = last.crumbs.iter().map(|c| c.kind.as_str()).collect();
        assert_eq!(kinds, vec!["decode", "model_load"]);
        assert_eq!(last.crumbs[0].path, "/photos/a.jpg");
        // Reported once: the file is gone for the next launch.
        assert!(!logs.join(IN_PROGRESS_FILE).exists());
        let (_store, again) = Store::open(&logs, &userdata);
        assert!(again.is_empty());
        let _ = std::fs::remove_dir_all(logs.parent().unwrap());
    }

    #[test]
    fn torn_file_reports_unknown_stop() {
        let (logs, userdata) = temp_dirs("torn");
        std::fs::write(logs.join(IN_PROGRESS_FILE), "{\"version\":1,\"active\":[{\"ki").unwrap();
        let (_store, last) = Store::open(&logs, &userdata);
        assert!(last.unreadable);
        assert!(last.crumbs.is_empty());
        assert!(!logs.join(IN_PROGRESS_FILE).exists());
        let _ = std::fs::remove_dir_all(logs.parent().unwrap());
    }

    #[test]
    fn panic_unwind_clears_the_breadcrumb() {
        let (logs, userdata) = temp_dirs("panic");
        let (store, _) = Store::open(&logs, &userdata);
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _g = store.begin("decode", Path::new("/photos/bad.jpg"));
            panic!("decoder error");
        }));
        assert!(result.is_err());
        assert!(store.active().is_empty());
        assert!(!logs.join(IN_PROGRESS_FILE).exists());
        let _ = std::fs::remove_dir_all(logs.parent().unwrap());
    }

    #[test]
    fn skip_list_round_trips_and_dedupes() {
        let (logs, userdata) = temp_dirs("skip");
        let (store, _) = Store::open(&logs, &userdata);
        assert!(!store.is_skipped(Path::new("/photos/a.jpg")));
        let list = store
            .add_skipped(&["/photos/a.jpg".into(), "/photos/a.jpg".into(), " ".into()])
            .unwrap();
        assert_eq!(list, vec!["/photos/a.jpg".to_string()]);
        assert!(store.is_skipped(Path::new("/photos/a.jpg")));
        assert!(!store.is_skipped(Path::new("/photos/b.jpg")));

        // Persisted: a fresh store sees it.
        let (store2, _) = Store::open(&logs, &userdata);
        assert!(store2.is_skipped(Path::new("/photos/a.jpg")));
        let list = store2.remove_skipped("/photos/a.jpg").unwrap();
        assert!(list.is_empty());
        let (store3, _) = Store::open(&logs, &userdata);
        assert!(!store3.is_skipped(Path::new("/photos/a.jpg")));
        let _ = std::fs::remove_dir_all(logs.parent().unwrap());
    }

    #[test]
    fn skip_list_is_relative_and_survives_a_moved_folder() {
        let (logs, userdata) = temp_dirs("moved");
        let root = userdata.parent().unwrap().to_path_buf();
        let photo = root.join("characters/vale/front.png");
        std::fs::create_dir_all(photo.parent().unwrap()).unwrap();
        std::fs::write(&photo, b"x").unwrap();

        // Recorded as an absolute path from an OLD location of the folder.
        let old = Path::new("/Volumes/old drive/AgenticStory/characters/vale/front.png");
        std::fs::write(
            userdata.join(SKIP_LIST_FILE),
            serde_json::json!({ "version": 1, "paths": [old.display().to_string()] }).to_string(),
        )
        .unwrap();
        let (store, _) = Store::open(&logs, &userdata);
        assert_eq!(store.skipped(), vec!["characters/vale/front.png".to_string()]);
        assert!(store.is_skipped(&photo));

        // New entries are stored relative too, and unskip takes either form.
        let other = root.join("stories/s/a.png");
        store.add_skipped(&[other.display().to_string()]).unwrap();
        assert!(store.skipped().contains(&"stories/s/a.png".to_string()));
        store.remove_skipped(&other.display().to_string()).unwrap();
        assert!(!store.is_skipped(&other));
        let _ = std::fs::remove_dir_all(logs.parent().unwrap());
    }

    #[test]
    fn skip_matches_canonical_spelling() {
        let (logs, userdata) = temp_dirs("canon");
        let (store, _) = Store::open(&logs, &userdata);
        let real = userdata.join("x.jpg");
        std::fs::write(&real, b"x").unwrap();
        let canonical = real.canonicalize().unwrap();
        store.add_skipped(&[canonical.display().to_string()]).unwrap();
        // The uncanonicalized spelling (temp_dir on macOS is a symlink) still matches.
        assert!(store.is_skipped(&real));
        let _ = std::fs::remove_dir_all(logs.parent().unwrap());
    }

    #[test]
    fn uninitialized_process_store_is_inert() {
        // Never call init() here; the statics stay empty in this test binary
        // unless another test set them, so only check the no-op contracts.
        assert!(!is_skipped(Path::new("/nowhere")));
        end(42);
    }
}
