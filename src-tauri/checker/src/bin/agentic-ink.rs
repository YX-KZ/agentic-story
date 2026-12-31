//! Standalone checker binary — the same crate the app executable embeds as
//! its `check` CLI mode. Used by CI for the binary-vs-TS parity sweep; it is
//! not distributed on its own.

fn main() {
    agentic_checker::attach_parent_console();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let rest: &[String] = if agentic_checker::is_check_invocation(&args) {
        &args[1..]
    } else {
        &args[..]
    };
    std::process::exit(agentic_checker::run_check_cli(rest));
}
