//! INCLUDE (multi-file stories): what the Rust resolver must accept and refuse.
//!
//! `src/lib/conformance/include_cases/` holds one story folder per case and
//! `expected.json`, the shared table. The Node resolver that vitest and the
//! dev CLI use runs the same table (`includeCases.test.ts`), so the two
//! implementations of the rules cannot drift. The resolver under test here
//! (`agentic_checker::include`) is the only code in the app and in the
//! shipped checker that opens an included file.
//!
//! The cases git can't hold (links, invalid bytes, sizes) are built in a
//! temp folder below, mirroring the vitest file case for case.
//!
//! ADDITIVE-FOREVER, like the conformance fixtures: extend by adding cases.

use std::path::{Path, PathBuf};

use agentic_checker::include::{
    resolve_includes, IncludeProblem, IncludeResolution, MAX_FILES, MAX_FILE_BYTES,
};
use agentic_story_lib::modules::{load_story, story_content_hash, story_content_hash_with_includes};
use serde_json::{json, Value};

fn cases_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/conformance/include_cases")
}

fn problem_json(p: &IncludeProblem) -> Value {
    json!({
        "code": p.code,
        "severity": if p.warning { "warning" } else { "error" },
        "line": p.line,
        "path": p.path,
        "file": p.file,
        "detail": p.detail,
        "other_line": p.other_line,
    })
}

fn resolution_json(r: &IncludeResolution) -> Value {
    json!({
        "files": r.files.iter().map(|f| json!({ "path": f.path, "line": f.line })).collect::<Vec<_>>(),
        "problems": r.problems.iter().map(problem_json).collect::<Vec<_>>(),
    })
}

fn resolve_case(name: &str) -> IncludeResolution {
    let dir = cases_root().join(name);
    let main_name = format!("{name}.ink");
    let source = std::fs::read_to_string(dir.join(&main_name)).expect("case main file");
    resolve_includes(&dir, &main_name, &source)
}

#[test]
fn every_case_on_disk_resolves_as_the_shared_table_says() {
    let expected: Value = serde_json::from_str(
        &std::fs::read_to_string(cases_root().join("expected.json")).expect("expected.json"),
    )
    .expect("expected.json parses");
    let expected = expected.as_object().expect("a map of cases");

    let mut folders: Vec<String> = std::fs::read_dir(cases_root())
        .expect("cases dir")
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    folders.sort();
    let mut named: Vec<String> = expected.keys().cloned().collect();
    named.sort();
    assert_eq!(folders, named, "every case folder has an expectation, and the other way round");

    for name in &folders {
        let got = resolution_json(&resolve_case(name));
        assert_eq!(got, expected[name]["resolve"], "case {name}");
    }
}

#[test]
fn the_escape_attempt_reads_nothing_from_the_folder_next_door() {
    // The target is real and would compile: only the folder rule refuses it.
    assert!(cases_root().join("basic/parts/scene.ink").is_file());
    let resolution = resolve_case("escape");
    assert!(resolution.files.is_empty());
    assert_eq!(resolution.problems.len(), 1);
    assert_eq!(resolution.problems[0].code, "include-parent");
}

/// The JSON handed to the checker bundle carries the same data, with every
/// character a story file can hold escaped.
#[test]
fn the_bundle_json_is_valid_and_complete() {
    for name in ["basic", "bad_paths", "duplicates", "unused", "wrong_case"] {
        let resolution = resolve_case(name);
        let parsed: Value =
            serde_json::from_str(&agentic_checker::include::resolution_to_json(&resolution))
                .unwrap_or_else(|e| panic!("case {name}: bundle JSON does not parse: {e}"));
        assert_eq!(parsed["problems"], resolution_json(&resolution)["problems"], "case {name}");
        let contents: Vec<&str> = resolution.files.iter().map(|f| f.content.as_str()).collect();
        let parsed_contents: Vec<&str> = parsed["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f["content"].as_str().unwrap())
            .collect();
        assert_eq!(parsed_contents, contents, "case {name}");
    }
    // Quotes, backslashes, control characters and non-ASCII text survive.
    let tricky = IncludeResolution {
        files: vec![agentic_checker::include::IncludedFile {
            path: "a.ink".to_string(),
            line: 1,
            content: "\"quoted\" back\\slash\ttab\r\nnew\u{1}ctl \u{2028} café 日本".to_string(),
        }],
        problems: vec![],
    };
    let parsed: Value =
        serde_json::from_str(&agentic_checker::include::resolution_to_json(&tricky)).unwrap();
    assert_eq!(parsed["files"][0]["content"].as_str().unwrap(), tricky.files[0].content);
}

// ── Cases built at test time ────────────────────────────────────────────────

/// A story folder `name/` with `name.ink` holding the given INCLUDE lines.
fn story(temp: &Path, name: &str, include_lines: &[String]) -> (PathBuf, String, String) {
    let dir = temp.join(name);
    std::fs::create_dir_all(&dir).unwrap();
    let mut lines: Vec<String> = include_lines.to_vec();
    lines.extend(["-> start", "=== start ===", "Hi.", "-> END", ""].map(String::from));
    let source = lines.join("\n");
    let main = format!("{name}.ink");
    std::fs::write(dir.join(&main), &source).unwrap();
    (dir, main, source)
}

fn codes(resolution: &IncludeResolution) -> Vec<String> {
    resolution
        .problems
        .iter()
        .map(|p| match p.line {
            Some(line) => format!("{}@{line}", p.code),
            None => p.code.to_string(),
        })
        .collect()
}

#[cfg(unix)]
fn dump(resolution: &IncludeResolution) -> String {
    format!("{:?}", resolution)
}

#[cfg(unix)]
#[test]
fn a_symbolic_link_to_a_file_is_refused_and_its_target_is_not_read() {
    let temp = tempfile::tempdir().unwrap();
    let outside = temp.path().join("outside_secret.ink");
    std::fs::write(&outside, "=== secret ===\nSECRET from outside the story folder.\n-> END\n").unwrap();
    let (dir, main, source) = story(temp.path(), "link_file", &["INCLUDE chapter.ink".to_string()]);
    std::os::unix::fs::symlink(&outside, dir.join("chapter.ink")).unwrap();

    let resolution = resolve_includes(&dir, &main, &source);
    assert!(resolution.files.is_empty());
    assert_eq!(codes(&resolution), vec!["include-symlink@1"]);
    assert!(!dump(&resolution).contains("SECRET"));
    // The message parts never name where the link points.
    assert!(!dump(&resolution).contains("outside_secret"));

    // A link to a file INSIDE the story folder is refused just the same.
    std::fs::write(dir.join("real.ink"), "=== real ===\nx\n-> END\n").unwrap();
    std::fs::remove_file(dir.join("chapter.ink")).unwrap();
    std::os::unix::fs::symlink(dir.join("real.ink"), dir.join("chapter.ink")).unwrap();
    assert_eq!(codes(&resolve_includes(&dir, &main, &source)), vec!["include-symlink@1"]);
}

#[cfg(unix)]
#[test]
fn a_file_reached_through_a_linked_folder_is_refused() {
    let temp = tempfile::tempdir().unwrap();
    let elsewhere = temp.path().join("elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();
    std::fs::write(elsewhere.join("chapter.ink"), "=== c ===\nSECRET via a linked folder.\n-> END\n").unwrap();
    let (dir, main, source) =
        story(temp.path(), "link_folder", &["INCLUDE parts/chapter.ink".to_string()]);
    std::os::unix::fs::symlink(&elsewhere, dir.join("parts")).unwrap();

    let resolution = resolve_includes(&dir, &main, &source);
    assert!(resolution.files.is_empty());
    assert_eq!(codes(&resolution), vec!["include-symlink@1"]);
    assert!(!dump(&resolution).contains("SECRET"));
}

#[cfg(unix)]
#[test]
fn a_story_folder_that_is_itself_a_link_still_loads_its_own_files() {
    let temp = tempfile::tempdir().unwrap();
    let (real, main, source) = story(temp.path(), "real_story", &["INCLUDE chapter.ink".to_string()]);
    std::fs::write(real.join("chapter.ink"), "=== c ===\nFrom the chapter.\n-> END\n").unwrap();
    let link_parent = temp.path().join("linked_stories");
    std::fs::create_dir_all(&link_parent).unwrap();
    let linked = link_parent.join("real_story");
    std::os::unix::fs::symlink(&real, &linked).unwrap();

    let resolution = resolve_includes(&linked, &main, &source);
    assert!(resolution.problems.is_empty(), "{}", dump(&resolution));
    assert_eq!(resolution.files.len(), 1);
    assert_eq!(resolution.files[0].path, "chapter.ink");

    // And through the app's loader, end to end.
    let story = load_story(&linked).expect("a linked story folder loads");
    assert_eq!(story.includes.len(), 1);
    assert!(story.include_problems.is_empty());
}

#[test]
fn a_file_that_is_not_utf8_text_is_refused() {
    let temp = tempfile::tempdir().unwrap();
    let (dir, main, source) = story(temp.path(), "not_utf8", &["INCLUDE chapter.ink".to_string()]);
    std::fs::write(dir.join("chapter.ink"), [0x3d, 0x3d, 0x3d, 0xff, 0xfe, 0x0a]).unwrap();
    assert_eq!(codes(&resolve_includes(&dir, &main, &source)), vec!["include-not-utf8@1"]);
}

#[test]
fn a_file_over_the_size_limit_is_refused_and_one_at_the_limit_loads() {
    let temp = tempfile::tempdir().unwrap();
    let (dir, main, source) = story(
        temp.path(),
        "too_large",
        &["INCLUDE big.ink".to_string(), "INCLUDE edge.ink".to_string()],
    );
    std::fs::write(dir.join("big.ink"), "x".repeat(MAX_FILE_BYTES as usize + 1)).unwrap();
    std::fs::write(dir.join("edge.ink"), "x".repeat(MAX_FILE_BYTES as usize)).unwrap();
    let resolution = resolve_includes(&dir, &main, &source);
    assert_eq!(codes(&resolution), vec!["include-too-large@1"]);
    assert_eq!(resolution.files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), vec!["edge.ink"]);
}

#[test]
fn the_storys_ink_files_together_stay_under_the_total_limit() {
    let temp = tempfile::tempdir().unwrap();
    let names = ["a", "b", "c", "d", "e"];
    let lines: Vec<String> = names.iter().map(|n| format!("INCLUDE {n}.ink")).collect();
    let (dir, main, source) = story(temp.path(), "total_size", &lines);
    for n in names {
        std::fs::write(dir.join(format!("{n}.ink")), "x".repeat(MAX_FILE_BYTES as usize - 10)).unwrap();
    }
    let resolution = resolve_includes(&dir, &main, &source);
    assert_eq!(codes(&resolution), vec!["include-total-size"]);
}

#[test]
fn more_than_the_allowed_number_of_includes_is_refused_once() {
    let temp = tempfile::tempdir().unwrap();
    let count = MAX_FILES + 3;
    let lines: Vec<String> = (0..count).map(|i| format!("INCLUDE c{i}.ink")).collect();
    let (dir, main, source) = story(temp.path(), "too_many", &lines);
    for i in 0..count {
        std::fs::write(dir.join(format!("c{i}.ink")), format!("=== k{i} ===\nx\n-> END\n")).unwrap();
    }
    let resolution = resolve_includes(&dir, &main, &source);
    assert_eq!(resolution.files.len(), MAX_FILES);
    assert_eq!(codes(&resolution), vec![format!("include-too-many@{}", MAX_FILES + 1)]);
}

// ── The app loader: Story fields and the save hash ──────────────────────────

fn stories_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../stories")
}

#[test]
fn the_loader_hands_the_frontend_the_included_files_in_include_order() {
    let story = load_story(&stories_root().join("conformance_include_test")).expect("loads");
    let paths: Vec<&str> = story.includes.iter().map(|i| i.path.as_str()).collect();
    assert_eq!(
        paths,
        vec!["parts/state.ink", "parts/first_room.ink", "parts/second_room.ink", "helpers.ink"]
    );
    assert!(story.include_problems.is_empty(), "{:?}", story.include_problems);
    // `ink_content` stays the main file: the launcher reads the cast and the
    // metadata from it.
    assert!(story.ink_content.contains("VAR _title = \"Conformance: INCLUDE\""));
    assert!(!story.ink_content.contains("=== first_room ==="));
    assert_eq!(story.metadata.title.as_deref(), Some("Conformance: INCLUDE"));
}

#[test]
fn a_single_file_story_keeps_the_hash_it_always_had() {
    let story = load_story(&stories_root().join("conformance_schema_2_test")).expect("loads");
    assert!(story.includes.is_empty());
    assert_eq!(story.content_hash, story_content_hash(&story.ink_content));
    assert_eq!(
        story_content_hash_with_includes(&story.ink_content, &[]),
        story_content_hash(&story.ink_content)
    );
}

#[test]
fn the_story_hash_covers_every_included_file() {
    let story = load_story(&stories_root().join("conformance_include_test")).expect("loads");
    let base = story_content_hash_with_includes(&story.ink_content, &story.includes);
    assert_eq!(story.content_hash, base);
    assert!(base.starts_with("blake3:") && base.len() == "blake3:".len() + 64);
    // The main file alone is a different story.
    assert_ne!(base, story_content_hash(&story.ink_content));

    // An edit to any one included file changes the hash.
    for index in 0..story.includes.len() {
        let mut edited = story.includes.clone();
        edited[index].content.push_str("\n// edited\n");
        assert_ne!(
            story_content_hash_with_includes(&story.ink_content, &edited),
            base,
            "an edit to {} went unnoticed",
            story.includes[index].path
        );
    }

    // A CRLF checkout or a BOM in an included file is not an edit.
    let mut crlf = story.includes.clone();
    for include in &mut crlf {
        include.content = format!("\u{feff}{}", include.content.replace('\n', "\r\n"));
    }
    assert_eq!(story_content_hash_with_includes(&story.ink_content, &crlf), base);

    // Moving text from one file to another is an edit, even when the
    // concatenation of the two files is unchanged.
    let mut moved = story.includes.clone();
    let cut = moved[0].content.len() - 10;
    let tail = moved[0].content.split_off(cut);
    moved[1].content = format!("{tail}{}", moved[1].content);
    assert_ne!(story_content_hash_with_includes(&story.ink_content, &moved), base);

    // The order the files are handed over in does not matter.
    let mut reversed = story.includes.clone();
    reversed.reverse();
    assert_eq!(story_content_hash_with_includes(&story.ink_content, &reversed), base);
}
