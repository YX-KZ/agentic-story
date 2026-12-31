//! Child-process helpers.
//!
//! The release app is a GUI-subsystem exe (`windows_subsystem = "windows"`), so
//! it owns no console. Windows then allocates a fresh console window for every
//! console-subsystem child it spawns (`nvidia-smi`, `tasklist`, `taskkill`,
//! `llama-server`, …) — a black box that flashes on screen. `CREATE_NO_WINDOW`
//! suppresses it; stdout/stderr pipes are unaffected. No-ops off Windows.

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Keep a spawned `std` child from opening a console window on Windows.
pub fn hide_window(cmd: &mut std::process::Command) -> &mut std::process::Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Same, for a `tokio` child.
pub fn hide_window_tokio(cmd: &mut tokio::process::Command) -> &mut tokio::process::Command {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}
