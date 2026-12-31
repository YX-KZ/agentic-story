//! Headless Agentic Ink story checker — the `agentic-story check` CLI mode.
//!
//! Hosts the esbuild-bundled TypeScript checker (js/bundle.js — the SAME
//! preprocessor, vendored inkjs compiler, lint, and audit the app runs) under
//! QuickJS. All checking behavior lives in the bundle; this crate only reads
//! the story file, invokes `__agenticCheckCli`, prints its output, and maps
//! the exit code. Static by construction: the bundle compiles in memory and
//! never executes story externals, launches models, or writes player state.
//!
//! Exit codes: 0 clean (or warnings, non-strict) · 1 validation failure
//! (or warnings under --strict) · 2 tool/usage failure.

use rquickjs::{CatchResultExt, Context, Function, Runtime};

pub mod include;

const CHECKER_BUNDLE: &str = include_str!("../js/bundle.js");

const USAGE: &str = "usage: agentic-story check <story.ink> [--strict] [--json]\n\
Give the story's main .ink file. Files it INCLUDEs are read from the same folder and checked with it;\n\
given an included file, the whole story is checked from its main file.\n\
Findings name a rule; the matching authoring-kit docs page diagnostics/<rule>.md explains the fix.\n\
Characters: agentic-story check <character folder> [--strict] [--json] (also characters/ or a story folder).";

/// On Windows GUI-subsystem builds, stdout is detached — reattach to the
/// invoking console so CLI output is visible when run from a terminal.
pub fn attach_parent_console() {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

/// True when the process argv selects the checker CLI mode.
pub fn is_check_invocation(args: &[String]) -> bool {
    matches!(args.first().map(String::as_str), Some("check") | Some("-c"))
}

/// Run the `check` CLI: parse flags, read the story, run the bundle, print.
/// Returns the process exit code.
pub fn run_check_cli(args: &[String]) -> i32 {
    // args excludes the leading "check"/"-c" token.
    let strict = args.iter().any(|a| a == "--strict");
    let json = args.iter().any(|a| a == "--json");
    let files: Vec<&String> = args.iter().filter(|a| !a.starts_with("--")).collect();
    if files.len() != 1 {
        eprintln!("{USAGE}");
        return 2;
    }
    // A chapter of a multi-file story can't be checked alone (its knots
    // divert into the other files): check the whole story from its main file.
    let given = std::path::Path::new(files[0].as_str());
    let chapter_main = include::story_main_for_chapter(given).map(|main| {
        // Shown to the user: relative to where they ran the command.
        std::env::current_dir()
            .and_then(std::fs::canonicalize)
            .ok()
            .and_then(|cwd| main.strip_prefix(&cwd).ok().map(std::path::Path::to_path_buf))
            .unwrap_or(main)
    });
    let file_path = chapter_main.clone().unwrap_or_else(|| given.to_path_buf());
    let file = file_path.to_string_lossy().to_string();
    if chapter_main.is_some() && !json {
        println!(
            "{} is part of {file} (it is INCLUDEd there). Checking the whole story.",
            files[0]
        );
    }
    let source = match std::fs::read_to_string(&file_path) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("agentic-story check: cannot read {file}: {e}");
            return 2;
        }
    };

    // Resolve, check and read the files the main file INCLUDEs. The bundle
    // receives their contents; it has no file access of its own.
    let story_dir = match file_path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.to_path_buf(),
        _ => std::path::PathBuf::from("."),
    };
    let story_dir = std::fs::canonicalize(&story_dir).unwrap_or(story_dir);
    let main_name = file_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let includes_json =
        include::resolution_to_json(&include::resolve_includes(&story_dir, &main_name, &source));

    // The inkjs compiler is deeply recursive on large stories, and stack
    // frame sizes balloon in debug builds; the platform main thread can be
    // as small as 1 MB (Windows). Run on a dedicated thread with a known
    // large stack so behavior is identical across platforms and profiles.
    let source_owned = source;
    let file_owned = file.to_string();
    let result = std::thread::Builder::new()
        .stack_size(32 * 1024 * 1024)
        .spawn(move || run_bundle(&source_owned, &file_owned, strict, json, &includes_json))
        .expect("spawn checker thread")
        .join()
        .unwrap_or_else(|_| Err("checker thread panicked".to_string()));

    match result {
        Ok((output, exit_code)) => {
            println!("{output}");
            exit_code
        }
        Err(e) => {
            eprintln!("agentic-story check: checker failed: {e}");
            2
        }
    }
}

/// `includes_json` is `include::resolution_to_json(..)` for the story, or
/// `EMPTY_INCLUDES` for a bare source.
fn run_bundle(
    source: &str,
    file_name: &str,
    strict: bool,
    json: bool,
    includes_json: &str,
) -> Result<(String, i32), String> {
    let rt = Runtime::new().map_err(|e| e.to_string())?;
    // Generous limit — the compiler's recursion depth scales with story size,
    // and debug-profile JS frames are several times larger than release ones.
    // run_check_cli hosts us on a 32 MB thread; tests run on their own stacks,
    // so keep the QuickJS ceiling comfortably under both.
    rt.set_max_stack_size(16 * 1024 * 1024);
    let ctx = Context::full(&rt).map_err(|e| e.to_string())?;

    ctx.with(|ctx| {
        // The bundle logs preprocessor progress via console.* — swallow it so
        // stdout stays reserved for the report (mandatory for --json).
        ctx.eval::<(), _>(
            "globalThis.console = { log: function(){}, warn: function(){}, \
             error: function(){}, info: function(){}, debug: function(){} };",
        )
        .catch(&ctx)
        .map_err(|e| e.to_string())?;

        ctx.eval::<(), _>(CHECKER_BUNDLE.as_bytes())
            .catch(&ctx)
            .map_err(|e| format!("bundle eval: {e}"))?;

        let f: Function = ctx
            .globals()
            .get("__agenticCheckCli")
            .map_err(|e| e.to_string())?;
        let raw: String = f
            .call((source, file_name, strict, json, includes_json))
            .catch(&ctx)
            .map_err(|e| format!("check call: {e}"))?;

        // {"output": "...", "exitCode": N} — parse without a JSON dependency
        // by re-entering QuickJS.
        let parse: Function = ctx
            .eval("(function(s){var r=JSON.parse(s);return [r.output, String(r.exitCode)];})")
            .catch(&ctx)
            .map_err(|e| e.to_string())?;
        let parsed: Vec<String> = parse.call((raw,)).catch(&ctx).map_err(|e| e.to_string())?;
        let exit_code = parsed
            .get(1)
            .and_then(|s| s.parse::<i32>().ok())
            .unwrap_or(2);
        Ok((parsed.first().cloned().unwrap_or_default(), exit_code))
    })
}

/// The includes argument for a source that has no folder (tests).
#[cfg(test)]
const EMPTY_INCLUDES: &str = "{\"files\":[],\"problems\":[]}";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_story_passes() {
        let source = "=== scene ===\nHello.\n-> END\n";
        let (output, code) =
            run_bundle(source, "test.ink", true, false, EMPTY_INCLUDES).expect("bundle runs");
        assert_eq!(code, 0, "output: {output}");
        assert!(output.contains("PASS"));
    }

    #[test]
    fn broken_story_fails_with_help_pointer() {
        let source = "=== broken ===\n# timer_duration: 10s\n-> missing\n";
        let (output, code) =
            run_bundle(source, "test.ink", false, false, EMPTY_INCLUDES).expect("bundle runs");
        assert_eq!(code, 1, "output: {output}");
        assert!(output.contains("duration-suffix"));
        assert!(output.contains("diagnostics/duration-suffix.md"));
    }

    #[test]
    fn json_mode_is_machine_readable() {
        let source = "=== scene ===\nHello.\n-> END\n";
        let (output, code) =
            run_bundle(source, "test.ink", false, true, EMPTY_INCLUDES).expect("bundle runs");
        assert_eq!(code, 0);
        assert!(output.starts_with('{'), "not JSON: {output}");
        assert!(output.contains("\"exitCode\":0"));
    }
}
