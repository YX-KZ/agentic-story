// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // CLI mode: `agentic-story check story.ink [--strict] [--json]` (or -c)
    // runs the headless story checker and exits — the GUI/webview never
    // initializes. One executable, so a user who has already approved the
    // app to run games gets the checker with no further security prompts.
    // `check <character folder>` (or a folder of characters, a story folder,
    // a character .toml) runs the character checker instead, on the app's
    // own loader.
    let args: Vec<String> = std::env::args().skip(1).collect();
    if agentic_checker::is_check_invocation(&args) {
        agentic_checker::attach_parent_console();
        use agentic_story_lib::modules::character_check;
        if character_check::is_character_target(&args[1..]) {
            std::process::exit(character_check::run_cli(&args[1..]));
        }
        std::process::exit(agentic_checker::run_check_cli(&args[1..]));
    }

    agentic_story_lib::run()
}
