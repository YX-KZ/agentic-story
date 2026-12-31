//! Durable intent for the most recent model download. Partial bytes stay in
//! the transport's own cache; this record lets a new app process offer Resume.

use std::path::Path;
use serde::{Deserialize, Serialize};
use super::download::ModelRole;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DownloadRequest {
    Role { role: ModelRole },
    Chat { files: Vec<(String, String)> },
    Story { url: String, sha256: Option<String>, force_unsafe: bool },
    AllRequired,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct InterruptedDownload {
    pub id: String,
    pub label: String,
    pub filename: Option<String>,
    pub request: DownloadRequest,
}

#[derive(Clone, Debug, Serialize)]
pub struct ResumeState {
    pub active: bool,
    pub download: Option<InterruptedDownload>,
}

pub fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut file = atomic_write_file::AtomicWriteFile::open(path).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut file, value).map_err(|e| e.to_string())?;
    file.commit().map_err(|e| e.to_string())
}

pub fn read(path: &Path) -> Result<Option<InterruptedDownload>, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("Invalid download resume record: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Cannot read download resume record: {e}")),
    }
}

pub fn save(path: &Path, request: DownloadRequest, label: String, filename: Option<String>) -> Result<InterruptedDownload, String> {
    let record = InterruptedDownload { id: uuid::Uuid::new_v4().to_string(), label, filename, request };
    write_json(path, &Some(&record))?;
    Ok(record)
}

pub fn complete(path: &Path, id: &str) -> Result<(), String> {
    if read(path)?.is_some_and(|record| record.id == id) {
        write_json(path, &Option::<InterruptedDownload>::None)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resume_survives_a_new_reader_and_old_completion_cannot_erase_new_job() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("download_resume.json");
        assert!(read(&path).unwrap().is_none());
        let first = save(&path, DownloadRequest::Story {
            url: "https://huggingface.co/a/b/resolve/main/model.gguf".into(),
            sha256: Some("abc".into()), force_unsafe: false,
        }, "Model".into(), Some("model.gguf".into())).unwrap();
        let restored = read(&path).unwrap().unwrap();
        assert_eq!(restored.id, first.id);
        assert!(matches!(restored.request, DownloadRequest::Story { sha256: Some(ref sha), force_unsafe: false, .. } if sha == "abc"));
        let next = save(&path, DownloadRequest::AllRequired, "Required models".into(), None).unwrap();
        complete(&path, &first.id).unwrap();
        assert_eq!(read(&path).unwrap().unwrap().id, next.id);
        complete(&path, &next.id).unwrap();
        assert!(read(&path).unwrap().is_none());
    }
}
