//! Persistent capture of llama-server output.
//!
//! Release builds have no console, so everything the engine prints is appended
//! to `userdata/logs/llama-server.log`, rotated per launch (the previous
//! launch survives as `llama-server.log.1`). The in-memory [`OutputTail`]
//! keeps the most recent lines for inline error messages; this file is the
//! complete record.

use std::collections::VecDeque;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};

/// The llama.cpp build the app was bundled against (same file that
/// `get_llama_build_info` reports in the About popup).
const PINNED_LLAMA_VERSION: &str = include_str!("../../LLAMA_VERSION");

/// Rotate `path` aside to `{path}.1` (clobbering any previous `.1`) so each
/// launch starts a fresh log while the previous one stays retrievable.
pub fn rotate(path: &Path) {
    if !path.exists() {
        return;
    }
    let mut rotated = path.as_os_str().to_owned();
    rotated.push(".1");
    let rotated = PathBuf::from(rotated);
    if let Err(e) = std::fs::rename(path, &rotated) {
        log::warn!("Failed to rotate {}: {}", path.display(), e);
    }
}

/// Line-oriented writer for llama-server output. Cloneable — all clones share
/// one file handle. [`ChildLogWriter::disabled`] yields a no-op writer so a
/// logging failure never blocks a model load.
#[derive(Clone)]
pub struct ChildLogWriter {
    file: Option<Arc<Mutex<std::fs::File>>>,
}

impl ChildLogWriter {
    /// Open (create/truncate) the log file, creating parent directories.
    pub fn create(path: &Path) -> std::io::Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let file = std::fs::File::create(path)?;
        Ok(Self {
            file: Some(Arc::new(Mutex::new(file))),
        })
    }

    /// A writer that drops everything (used when the log file can't be opened).
    pub fn disabled() -> Self {
        Self { file: None }
    }

    fn write(&self, text: &str) {
        if let Some(file) = &self.file {
            if let Ok(mut f) = file.lock() {
                // Flush per line: a crashing llama-server must not take its
                // last (usually most informative) lines down with it.
                let _ = f.write_all(text.as_bytes());
                let _ = f.flush();
            }
        }
    }

    /// One output line from the child, tagged with stream and wall-clock time.
    pub fn line(&self, stream: &str, line: &str) {
        let ts = chrono::Local::now().format("%H:%M:%S%.3f");
        self.write(&format!("[{ts} {stream}] {line}\n"));
    }

    /// Launch banner: everything needed to reproduce the spawn by hand.
    pub fn header(&self, binary: &Path, args: &[String]) {
        self.write(&format!(
            "=== llama-server launch {} ===\nbinary: {}\npinned llama.cpp: {}\nargv: {}\n\n",
            chrono::Local::now().to_rfc3339(),
            binary.display(),
            PINNED_LLAMA_VERSION.trim(),
            args.join(" "),
        ));
    }
}

/// Bounded ring buffer of recent llama-server output lines, surfaced in error
/// messages. 200 lines comfortably covers llama.cpp's startup dump, so the
/// actual failure line survives even when followed by shutdown noise.
#[derive(Clone, Default)]
pub struct OutputTail {
    inner: Arc<tokio::sync::Mutex<VecDeque<String>>>,
}

impl OutputTail {
    const CAPACITY: usize = 200;

    pub fn new() -> Self {
        Self::default()
    }

    pub async fn push(&self, line: String) {
        let mut buf = self.inner.lock().await;
        if buf.len() == Self::CAPACITY {
            buf.pop_front();
        }
        buf.push_back(line);
    }

    pub async fn snapshot(&self) -> String {
        let buf = self.inner.lock().await;
        buf.iter().cloned().collect::<Vec<_>>().join("\n")
    }

    pub async fn clear(&self) {
        self.inner.lock().await.clear();
    }
}

/// Per-layer chatter llama.cpp emits at the verbosity its allocation report
/// needs.
///
/// The report only appears at `-lv 4`, which also turns on one line per layer
/// for tensor assignment, cache filtering and graph reservation — a few
/// hundred lines that would fill the 200-line [`OutputTail`] error
/// classification reads, and bury the useful part of a bug report. Dropping
/// exactly these keeps a launch at roughly its old size while the numbers we
/// now depend on still come through.
fn is_per_layer_noise(line: &str) -> bool {
    const NOISE: &[&str] = &[
        "assigned to device",
        ": filtered",
        "sharing with layer",
        "reserving a graph for ubatch",
    ];
    NOISE.iter().any(|marker| line.contains(marker))
}

/// Drain one child stream to the debug log, the persistent file, and the tail.
///
/// Reads raw bytes and converts lossily: llama.cpp progress output can contain
/// invalid UTF-8, and `next_line()` would silently kill the whole reader on
/// the first bad byte, losing everything after it.
///
/// `observer` sees **every** line, including ones filtered from the log file —
/// it is how the allocation report is captured, and that has to happen as the
/// lines stream past rather than by scanning the tail afterwards.
pub async fn pump_child_stream<R>(
    reader: R,
    stream: &'static str,
    tail: OutputTail,
    file: ChildLogWriter,
    mut observer: impl FnMut(&str),
) where
    R: AsyncRead + Unpin,
{
    let mut reader = BufReader::new(reader);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf).await {
            Ok(0) => break, // EOF — child exited or closed the stream
            Ok(_) => {
                let line = String::from_utf8_lossy(&buf);
                let line = line.trim_end_matches(['\n', '\r']);

                observer(line);

                if is_per_layer_noise(line) {
                    continue;
                }
                log::debug!("[llama-server {stream}] {line}");
                file.line(stream, line);
                tail.push(format!("[{stream}] {line}")).await;
            }
            Err(e) => {
                log::warn!("llama-server {stream} reader failed: {e}");
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rotate_keeps_previous_launch() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("llama-server.log");
        let rotated = dir.path().join("llama-server.log.1");

        // Nothing to rotate: no-op, no files created.
        rotate(&path);
        assert!(!path.exists() && !rotated.exists());

        std::fs::write(&path, "first launch").unwrap();
        rotate(&path);
        assert!(!path.exists());
        assert_eq!(std::fs::read_to_string(&rotated).unwrap(), "first launch");

        // Second rotation clobbers the old .1.
        std::fs::write(&path, "second launch").unwrap();
        rotate(&path);
        assert_eq!(std::fs::read_to_string(&rotated).unwrap(), "second launch");
    }

    #[test]
    fn test_writer_persists_lines_and_header() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("llama-server.log");
        let writer = ChildLogWriter::create(&path).unwrap();
        writer.header(Path::new("/bin/llama-server"), &["--model".into(), "x.gguf".into()]);
        writer.line("stderr", "srv  main: listening on http://127.0.0.1:1234");

        let content = std::fs::read_to_string(&path).unwrap();
        assert!(content.contains("binary: /bin/llama-server"));
        assert!(content.contains("argv: --model x.gguf"));
        assert!(content.contains("listening on http://127.0.0.1:1234"));
        assert!(content.contains("stderr"));
    }

    #[tokio::test]
    async fn test_output_tail_eviction() {
        let tail = OutputTail::new();
        for i in 0..(OutputTail::CAPACITY + 5) {
            tail.push(format!("line {i}")).await;
        }
        let snap = tail.snapshot().await;
        let lines: Vec<&str> = snap.lines().collect();
        assert_eq!(lines.len(), OutputTail::CAPACITY);
        assert_eq!(lines[0], "line 5");
        assert_eq!(*lines.last().unwrap(), format!("line {}", OutputTail::CAPACITY + 4));
    }

    #[tokio::test]
    async fn test_pump_survives_invalid_utf8() {
        let mut bytes = b"good line\n".to_vec();
        bytes.extend_from_slice(&[b'b', b'a', b'd', 0xFF, 0xFE, b'\n']);
        bytes.extend_from_slice(b"after the bad bytes\n");

        let tail = OutputTail::new();
        pump_child_stream(
            &bytes[..],
            "stderr",
            tail.clone(),
            ChildLogWriter::disabled(),
            |_| {},
        )
        .await;

        let snap = tail.snapshot().await;
        assert!(snap.contains("good line"));
        assert!(snap.contains('\u{FFFD}'), "bad bytes should be replaced, not fatal");
        assert!(
            snap.contains("after the bad bytes"),
            "reader must keep going past invalid UTF-8"
        );
        assert!(snap.contains("[stderr]"));
    }

    /// The observer must see the lines the log drops, or raising verbosity to
    /// reach the allocation report would cost us the very lines we raised it
    /// for.
    #[tokio::test]
    async fn per_layer_noise_is_filtered_from_the_log_but_not_the_observer() {
        let input = b"load_tensors: layer   0 assigned to device MTL0, is_swa = 1\n\
                      llama_kv_cache: layer   1: filtered\n\
                      llama_kv_cache:       MTL0 KV buffer size =    48.00 MiB\n\
                      srv  llama_server: model loaded\n"
            .to_vec();

        let tail = OutputTail::new();
        let seen = std::sync::Arc::new(Mutex::new(Vec::new()));
        let collect = seen.clone();
        pump_child_stream(
            &input[..],
            "stderr",
            tail.clone(),
            ChildLogWriter::disabled(),
            move |line| collect.lock().unwrap().push(line.to_string()),
        )
        .await;

        let snap = tail.snapshot().await;
        assert!(!snap.contains("assigned to device"), "noise reached the tail");
        assert!(!snap.contains(": filtered"), "noise reached the tail");
        assert!(snap.contains("KV buffer size"), "allocation line was dropped");
        assert!(snap.contains("model loaded"));

        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 4, "observer must see every line");
        assert!(seen.iter().any(|l| l.contains("assigned to device")));
    }
}
