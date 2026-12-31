//! Crash breadcrumbs and the skip list — see `fs/breadcrumb.rs`.
//!
//! The launcher asks `get_last_stop` once per app run; if the previous run
//! died mid-operation it offers to put the files involved on the skip list.
//! Settings → Data lists the skip list and removes entries. The webview's
//! story compiler brackets itself with `crash_breadcrumb_begin`/`_end`
//! because that work runs in the webview, not in Rust.

use serde_json::json;
use tauri::AppHandle;

use crate::fs::breadcrumb::{self, LastStop};
use crate::transparency::{Category, Severity, TransparencyEmitter, TransparencyLogEntry};

/// What the previous run was doing when it stopped, reported once per run.
#[tauri::command]
pub fn get_last_stop(app: AppHandle) -> LastStop {
    let last = breadcrumb::take_last_stop();
    if !last.is_empty() {
        let message = if last.unreadable {
            "The previous run stopped unexpectedly; the file it was reading is unknown".to_string()
        } else {
            format!(
                "The previous run stopped while working on {} file(s): {}",
                last.crumbs.len(),
                last.crumbs
                    .iter()
                    .map(|c| format!("{} ({})", c.path, c.kind))
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        };
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(Category::System, Severity::Warning, "crash_breadcrumb", message)
                .with_details(json!({ "crumbs": last.crumbs, "unreadable": last.unreadable })),
        );
    }
    last
}

/// Files the user asked the app never to read again.
#[tauri::command]
pub fn list_skipped_files() -> Vec<String> {
    breadcrumb::skipped()
}

/// Add files to the skip list. Returns the full list.
#[tauri::command]
pub fn skip_files(app: AppHandle, paths: Vec<String>) -> Result<Vec<String>, String> {
    let list = breadcrumb::add_skipped(&paths)?;
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Info,
            "crash_breadcrumb",
            format!("Added {} file(s) to the skip list", paths.len()),
        )
        .with_details(json!({
            "paths": paths,
            "skip_list": breadcrumb::skip_list_path(),
            "disk_access": "intended",
        })),
    );
    Ok(list)
}

/// Remove one file from the skip list. Returns the full list.
#[tauri::command]
pub fn unskip_file(app: AppHandle, path: String) -> Result<Vec<String>, String> {
    let list = breadcrumb::remove_skipped(&path)?;
    let _ = app.emit_transparency_log(
        TransparencyLogEntry::new(
            Category::DiskWrite,
            Severity::Info,
            "crash_breadcrumb",
            format!("Removed {} from the skip list", path),
        )
        .with_details(json!({
            "path": path,
            "skip_list": breadcrumb::skip_list_path(),
            "disk_access": "intended",
        })),
    );
    Ok(list)
}

/// Start a breadcrumb for work that runs in the webview (story compilation).
/// Returns an id for `crash_breadcrumb_end`.
#[tauri::command]
pub fn crash_breadcrumb_begin(kind: String, path: String) -> u64 {
    breadcrumb::begin_raw(&kind, std::path::Path::new(&path))
}

/// Finish a webview breadcrumb.
#[tauri::command]
pub fn crash_breadcrumb_end(id: u64) {
    breadcrumb::end(id);
}
