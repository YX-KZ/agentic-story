//! Corpus gate: every story in the repo must pass the SHIPPED checker in
//! strict mode — the same requirement `pnpm test:stories` enforces via the
//! TS path. If the embedded bundle, QuickJS hosting, or stack sizing drifts
//! from the TS checker, repo stories fail here first. (The byte-level
//! binary-vs-TS parity sweep lives in scripts/checker-parity.sh / CI.)

use agentic_checker::run_check_cli;

#[test]
fn every_repo_story_passes_strict() {
    let stories_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../stories")
        .canonicalize()
        .expect("stories dir");
    let mut checked = 0;
    let mut failures = Vec::new();
    for entry in std::fs::read_dir(&stories_root).expect("read stories") {
        let entry = entry.expect("entry");
        let name = entry.file_name();
        let ink = entry.path().join(format!("{}.ink", name.to_string_lossy()));
        if !ink.is_file() {
            continue;
        }
        let code = run_check_cli(&[
            ink.to_string_lossy().to_string(),
            "--strict".to_string(),
            "--json".to_string(),
        ]);
        if code != 0 {
            failures.push(format!("{} (exit {code})", ink.display()));
        }
        checked += 1;
    }
    assert!(checked > 20, "expected the full story corpus, saw {checked}");
    assert!(failures.is_empty(), "stories failing strict check:\n{}", failures.join("\n"));
}
