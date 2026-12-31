//! Minimal file logger backing the `log` facade.
//!
//! Release builds have no console: without a backend, every `log::` call in
//! the backend — including the full llama-server launch command — is silently
//! dropped. This logger writes `userdata/logs/app.log` (previous run kept as
//! `app.log.1`) and mirrors to stderr so dev-terminal output is unchanged.
//!
//! `RUST_LOG` accepts a bare level token (`off|error|warn|info|debug|trace`);
//! module-path filters are not supported. Default level: `info`.

use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

use log::{LevelFilter, Log, Metadata, Record};

struct AppLogger {
    /// `None` when the log file couldn't be opened — stderr-only fallback.
    file: Option<Mutex<std::fs::File>>,
}

impl Log for AppLogger {
    fn enabled(&self, _metadata: &Metadata) -> bool {
        // Level filtering happens in the `log` macros via set_max_level.
        true
    }

    fn log(&self, record: &Record) {
        let line = format!(
            "[{} {:5} {}] {}\n",
            chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%.3f"),
            record.level(),
            record.target(),
            record.args()
        );
        eprint!("{line}");
        if let Some(file) = &self.file {
            if let Ok(mut f) = file.lock() {
                // Flush per line: crash diagnostics are exactly the lines
                // that would sit in a buffer when the process dies.
                let _ = f.write_all(line.as_bytes());
                let _ = f.flush();
            }
        }
    }

    fn flush(&self) {}
}

/// Parse a bare `RUST_LOG` level token. Anything unrecognized (including
/// module-path filter syntax) falls back to the `info` default.
pub fn parse_level(env: Option<&str>) -> LevelFilter {
    match env.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("off") => LevelFilter::Off,
        Some("error") => LevelFilter::Error,
        Some("warn") => LevelFilter::Warn,
        Some("info") => LevelFilter::Info,
        Some("debug") => LevelFilter::Debug,
        Some("trace") => LevelFilter::Trace,
        _ => LevelFilter::Info,
    }
}

/// Install the logger. Never fatal — an app that can't log must still run.
pub fn init(logs_dir: &Path) {
    let path = logs_dir.join("app.log");
    let file = std::fs::create_dir_all(logs_dir)
        .and_then(|_| {
            crate::llm::child_log::rotate(&path);
            std::fs::File::create(&path)
        })
        .map_err(|e| {
            eprintln!(
                "Could not open {} ({}) — logging to stderr only",
                path.display(),
                e
            );
        })
        .ok()
        .map(Mutex::new);

    let level = parse_level(std::env::var("RUST_LOG").ok().as_deref());
    if log::set_boxed_logger(Box::new(AppLogger { file })).is_ok() {
        log::set_max_level(level);
    }
    install_panic_hook();
}

/// Panics go to app.log too. A release build has no console, and a command
/// that panics can leave its frontend call waiting forever — without this
/// line the only trace is a frontend stall report naming the command.
/// The default hook still runs afterwards (stderr output, abort behaviour).
fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("{}", panic_line(info));
        previous(info);
    }));
}

fn panic_line(info: &std::panic::PanicHookInfo<'_>) -> String {
    let thread = std::thread::current();
    let payload = info
        .payload()
        .downcast_ref::<&str>()
        .map(|s| (*s).to_string())
        .or_else(|| info.payload().downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "(non-string panic payload)".to_string());
    let location = info
        .location()
        .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
        .unwrap_or_else(|| "unknown location".to_string());
    format!(
        "PANIC in thread '{}' at {}: {}\n{}",
        thread.name().unwrap_or("<unnamed>"),
        location,
        payload,
        std::backtrace::Backtrace::force_capture()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_level() {
        assert_eq!(parse_level(None), LevelFilter::Info);
        assert_eq!(parse_level(Some("debug")), LevelFilter::Debug);
        assert_eq!(parse_level(Some("WARN")), LevelFilter::Warn);
        assert_eq!(parse_level(Some(" trace ")), LevelFilter::Trace);
        assert_eq!(parse_level(Some("off")), LevelFilter::Off);
        // Module-filter syntax and garbage fall back to the default.
        assert_eq!(parse_level(Some("agentic_story::llm=debug")), LevelFilter::Info);
        assert_eq!(parse_level(Some("loud")), LevelFilter::Info);
    }
}
