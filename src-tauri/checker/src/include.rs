//! Multi-file stories: resolve, check and read the files a story's main
//! `.ink` file INCLUDEs.
//!
//! This is the only code in the app and in the shipped checker that opens an
//! included file. The app's story loader and `agentic-story check` both call
//! [`resolve_includes`]; the JS side (the compiler, the linter) receives the
//! file contents and never a path it could open.
//!
//! An INCLUDE path is story-supplied, and a story folder usually arrives as an
//! unpacked archive, so the path is treated as hostile:
//!
//! 1. **Path form** (no disk access): relative, `/`-separated, ASCII names,
//!    no `..`, no drive or network prefix, ends in `.ink`.
//! 2. **No links**: the path is walked one component at a time from the story
//!    folder with the directory entry's own type, which does not follow a
//!    symbolic link. A link anywhere on the way is refused.
//! 3. **Exact spelling**: each component must match the directory listing
//!    byte for byte, so a story behaves the same on case-insensitive
//!    (macOS, Windows) and case-sensitive (Linux) filesystems.
//! 4. **Containment**: the canonical path must be inside the canonical story
//!    folder. This is the gate; 1–3 make it unreachable in practice.
//! 5. **Limits**: file count, file size, total size.
//!
//! The pure rules (the scan of the main file and the path form) exist twice:
//! here and in `src/lib/inkInclude.ts`, which Node hosts and the merge use.
//! The case tables in `src/lib/conformance/include_cases/` run against both,
//! and the merge refuses a story when the two disagree at load time.
//!
//! A problem carries a code and the path as the author wrote it. It never
//! carries an absolute path or any content of the file. The wording for each
//! code lives in `inkInclude.ts`.

use std::io::Read;
use std::path::{Path, PathBuf};

/// INCLUDE lines per story.
pub const MAX_FILES: usize = 100;
/// Bytes per included file (1 MiB).
pub const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// Bytes for the main file plus every included file (4 MiB).
pub const MAX_TOTAL_BYTES: u64 = 4 * 1024 * 1024;
/// Folder levels below the story folder.
pub const MAX_FOLDERS: usize = 4;
/// Characters in one INCLUDE path.
pub const MAX_PATH_LENGTH: usize = 200;

/// One included file, as read from disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IncludedFile {
    /// The path exactly as written after `INCLUDE`, relative to the story folder.
    pub path: String,
    /// 1-based line of the INCLUDE in the main file.
    pub line: usize,
    pub content: String,
}

/// One refused INCLUDE (or the warning for an `.ink` file nothing includes).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IncludeProblem {
    pub code: &'static str,
    pub warning: bool,
    /// 1-based line in the main file.
    pub line: Option<usize>,
    /// The INCLUDE path as the author wrote it.
    pub path: Option<String>,
    /// The file the problem is about, when it is not the main file.
    pub file: Option<String>,
    /// Code-specific extra: the other path, the name on disk.
    pub detail: Option<String>,
    /// Code-specific line reference (the earlier INCLUDE of a duplicate).
    pub other_line: Option<usize>,
}

impl IncludeProblem {
    fn at(code: &'static str, line: usize) -> Self {
        Self {
            code,
            warning: false,
            line: Some(line),
            path: None,
            file: None,
            detail: None,
            other_line: None,
        }
    }

    fn with_path(mut self, path: &str) -> Self {
        self.path = Some(path.to_string());
        self
    }

    fn with_detail(mut self, detail: Option<String>) -> Self {
        self.detail = detail;
        self
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct IncludeResolution {
    pub files: Vec<IncludedFile>,
    pub problems: Vec<IncludeProblem>,
}

// ── Scan (pure) ──────────────────────────────────────────────────────────────

/// Strip a BOM and turn CRLF (or a lone CR) into LF. Line count is unchanged.
pub fn normalize_ink_text(text: &str) -> String {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(c);
        }
    }
    out
}

/// Remove comments the way the Ink compiler does: `//` to the end of the
/// line, and `/* … */` blocks replaced by the newlines they contained, so line
/// numbers stay the same. Like the compiler, it does not know about string
/// literals. The flag is true when the text ends inside a block comment.
pub fn strip_ink_comments(text: &str) -> (String, bool) {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        if c == '/' && next == Some('/') {
            while i < chars.len() && chars[i] != '\n' && chars[i] != '\r' {
                i += 1;
            }
            continue;
        }
        if c == '/' && next == Some('*') {
            let mut j = i + 2;
            let mut closed = false;
            while j < chars.len() {
                if chars[j] == '*' && chars.get(j + 1) == Some(&'/') {
                    closed = true;
                    break;
                }
                if chars[j] == '\n' {
                    out.push('\n');
                }
                j += 1;
            }
            if !closed {
                return (out, true);
            }
            i = j + 2;
            continue;
        }
        out.push(c);
        i += 1;
    }
    (out, false)
}

/// The text after the keyword when the compiler would parse `line` as an
/// INCLUDE statement. No word boundary after the keyword, exactly like the
/// compiler: `INCLUDEfoo.ink` and a prose line starting with the word match.
fn include_rest(line: &str) -> Option<&str> {
    line.trim_start_matches([' ', '\t']).strip_prefix("INCLUDE")
}

/// A knot header (`== name`, `=== name ===`). One `=` is a stitch.
fn is_knot_header(line: &str) -> bool {
    line.trim_start_matches([' ', '\t']).starts_with("==")
}

/// The path a candidate names, or `None` when it names none.
fn candidate_path(rest: &str) -> Option<&str> {
    if !(rest.starts_with(' ') || rest.starts_with('\t')) {
        return None;
    }
    let path = rest.trim_matches([' ', '\t']);
    (!path.is_empty()).then_some(path)
}

const WINDOWS_DEVICE_NAMES: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// Check the FORM of an INCLUDE path (no disk access). Returns the first
/// failing code with its detail. `entry_names` are the lowercase main-file
/// names of this story folder; an included file can't be called one of them.
pub fn check_include_path(
    path: &str,
    entry_names: &[String],
) -> Option<(&'static str, Option<String>)> {
    if path.starts_with('"') || path.starts_with('\'') {
        return Some(("include-quoted", None));
    }
    if path.starts_with("\\\\") {
        return Some(("include-network", None));
    }
    if path.contains('\\') {
        return Some(("include-backslash", None));
    }
    if path.starts_with("//") {
        return Some(("include-network", None));
    }
    if path.starts_with('/') || path.starts_with('~') {
        return Some(("include-absolute", None));
    }
    if path.contains(':') {
        return Some(("include-drive", None));
    }
    let segments: Vec<&str> = path.split('/').collect();
    if segments.iter().any(|s| s.is_empty()) {
        return Some(("include-slashes", None));
    }
    if segments.iter().any(|s| *s == "..") {
        return Some(("include-parent", None));
    }
    if segments.iter().any(|s| *s == ".") {
        return Some(("include-dot", None));
    }
    if segments.iter().any(|s| s.starts_with('.')) {
        return Some(("include-hidden", None));
    }
    let allowed = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-';
    if segments.iter().any(|s| !s.chars().all(allowed) || s.ends_with('.')) {
        return Some(("include-chars", None));
    }
    let last = segments[segments.len() - 1];
    if !last.ends_with(".ink") || last.len() <= ".ink".len() {
        return Some(("include-not-ink", None));
    }
    for segment in &segments {
        let stem = segment.split('.').next().unwrap_or("").to_lowercase();
        if WINDOWS_DEVICE_NAMES.contains(&stem.as_str()) {
            return Some(("include-reserved-name", Some(segment.to_string())));
        }
    }
    if segments.len() - 1 > MAX_FOLDERS || path.chars().count() > MAX_PATH_LENGTH {
        return Some(("include-too-deep", None));
    }
    if segments.len() == 1 && entry_names.contains(&last.to_lowercase()) {
        return Some(("include-entry-name", Some(last.to_string())));
    }
    None
}

/// The lowercase main-file names of a story folder, plus the main file in use.
pub fn entry_file_names(story_folder_name: &str, main_file_name: &str) -> Vec<String> {
    let mut names = vec![main_file_name.to_lowercase()];
    for name in [
        format!("{}.ink", story_folder_name.to_lowercase()),
        "main.ink".to_string(),
        "story.ink".to_string(),
    ] {
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

/// A well-formed INCLUDE line of the main file, before the disk is touched.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IncludeDirective {
    /// 1-based line of the INCLUDE in the main file.
    pub line: usize,
    pub path: String,
}

/// Scan a main file for INCLUDE lines and apply every rule that needs no
/// disk: placement, path form, duplicates, the count limit.
pub fn scan_main_includes(
    main_source: &str,
    entry_names: &[String],
) -> (Vec<IncludeDirective>, Vec<IncludeProblem>) {
    let (stripped, _open_block) = strip_ink_comments(&normalize_ink_text(main_source));
    let lines: Vec<&str> = stripped.split('\n').collect();
    let first_knot = lines.iter().position(|l| is_knot_header(l));

    let mut directives: Vec<IncludeDirective> = Vec::new();
    let mut problems: Vec<IncludeProblem> = Vec::new();
    let mut reported_too_many = false;

    for (index, text) in lines.iter().enumerate() {
        let Some(rest) = include_rest(text) else { continue };
        let line = index + 1;
        if first_knot.is_some_and(|knot| index >= knot) {
            problems.push(IncludeProblem::at("include-position", line));
            continue;
        }
        let Some(path) = candidate_path(rest) else {
            problems.push(IncludeProblem::at("include-empty", line));
            continue;
        };
        if let Some((code, detail)) = check_include_path(path, entry_names) {
            problems.push(IncludeProblem::at(code, line).with_path(path).with_detail(detail));
            continue;
        }
        let lower = path.to_lowercase();
        if let Some(earlier) = directives.iter().find(|d| d.path.to_lowercase() == lower) {
            let code = if earlier.path == path { "include-duplicate" } else { "include-case-clash" };
            let mut problem = IncludeProblem::at(code, line)
                .with_path(path)
                .with_detail(Some(earlier.path.clone()));
            problem.other_line = Some(earlier.line);
            problems.push(problem);
            continue;
        }
        if directives.len() >= MAX_FILES {
            if !reported_too_many {
                problems.push(IncludeProblem::at("include-too-many", line));
            }
            reported_too_many = true;
            continue;
        }
        directives.push(IncludeDirective { line, path: path.to_string() });
    }
    (directives, problems)
}

// ── Disk gate ────────────────────────────────────────────────────────────────

/// Find `relative` under `story_dir` one component at a time, never following
/// a link, and requiring each name to match the directory listing exactly.
fn locate(story_dir: &Path, relative: &str) -> Result<PathBuf, (&'static str, Option<String>)> {
    let segments: Vec<&str> = relative.split('/').collect();
    let mut dir = story_dir.to_path_buf();
    let mut actual: Vec<String> = Vec::new();
    for (i, segment) in segments.iter().enumerate() {
        let is_last = i == segments.len() - 1;
        let entries: Vec<std::fs::DirEntry> = match std::fs::read_dir(&dir) {
            Ok(entries) => entries.flatten().collect(),
            Err(_) => return Err(("include-missing", None)),
        };
        let name_of = |e: &std::fs::DirEntry| e.file_name().to_string_lossy().to_string();
        let Some(exact) = entries.iter().find(|e| name_of(e) == *segment) else {
            let lower = segment.to_lowercase();
            if let Some(other) = entries.iter().find(|e| name_of(e).to_lowercase() == lower) {
                let mut spelled = actual.clone();
                spelled.push(name_of(other));
                spelled.extend(segments[i + 1..].iter().map(|s| s.to_string()));
                return Err(("include-case", Some(spelled.join("/"))));
            }
            return Err(("include-missing", None));
        };
        // The entry's own type: a symbolic link reports as a link, whatever
        // it points to. (On Windows this covers junctions as well.)
        let Ok(file_type) = exact.file_type() else {
            return Err(("include-missing", None));
        };
        if file_type.is_symlink() {
            return Err(("include-symlink", None));
        }
        if is_last {
            if !file_type.is_file() {
                return Err(("include-not-file", None));
            }
        } else if !file_type.is_dir() {
            return Err(("include-missing", None));
        }
        actual.push(segment.to_string());
        dir.push(segment);
    }
    Ok(dir)
}

/// Read a file through ONE open handle, with the size cap applied to what is
/// actually read (not to a size reported before the open).
fn read_capped(path: &Path) -> Result<String, &'static str> {
    let file = std::fs::File::open(path).map_err(|_| "include-unreadable")?;
    let metadata = file.metadata().map_err(|_| "include-unreadable")?;
    if !metadata.is_file() {
        return Err("include-not-file");
    }
    if metadata.len() > MAX_FILE_BYTES {
        return Err("include-too-large");
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "include-unreadable")?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err("include-too-large");
    }
    String::from_utf8(bytes).map_err(|_| "include-not-utf8")
}

/// Every `.ink` file under the story folder, relative with `/`. Links, hidden
/// entries and the story's own cast folder are skipped.
fn list_ink_files(story_dir: &Path) -> Vec<String> {
    fn walk(dir: &Path, prefix: &[String], depth: usize, found: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(file_type) = entry.file_type() else { continue };
            if file_type.is_symlink() || name.starts_with('.') {
                continue;
            }
            if file_type.is_dir() {
                if depth == 0 && name == "characters" {
                    continue;
                }
                if depth < MAX_FOLDERS {
                    let mut next = prefix.to_vec();
                    next.push(name);
                    walk(&entry.path(), &next, depth + 1, found);
                }
            } else if file_type.is_file() && name.ends_with(".ink") {
                let mut parts = prefix.to_vec();
                parts.push(name);
                found.push(parts.join("/"));
            }
        }
    }
    let mut found = Vec::new();
    walk(story_dir, &[], 0, &mut found);
    found.sort();
    found
}

/// Resolve, check and read the files a main file INCLUDEs.
///
/// `story_dir` is the folder the main file is in, `main_file_name` its file
/// name, `main_source` its text as read. Every INCLUDE line ends up either in
/// `files` or in `problems`; nothing outside `story_dir` is opened.
pub fn resolve_includes(
    story_dir: &Path,
    main_file_name: &str,
    main_source: &str,
) -> IncludeResolution {
    let folder_name = story_dir
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let (directives, mut problems) =
        scan_main_includes(main_source, &entry_file_names(&folder_name, main_file_name));
    let mut files: Vec<IncludedFile> = Vec::new();
    let mut total_bytes = main_source.len() as u64;

    let root = std::fs::canonicalize(story_dir).ok();

    for directive in &directives {
        let refuse = |code: &'static str, detail: Option<String>| {
            IncludeProblem::at(code, directive.line)
                .with_path(&directive.path)
                .with_detail(detail)
        };
        let located = match locate(story_dir, &directive.path) {
            Ok(path) => path,
            Err((code, detail)) => {
                problems.push(refuse(code, detail));
                continue;
            }
        };
        // Belt and braces after the no-link walk: the canonical path must
        // still be inside the canonical story folder. Fails closed.
        let contained = match (&root, std::fs::canonicalize(&located)) {
            (Some(root), Ok(real)) => real.starts_with(root) && real != *root,
            _ => false,
        };
        if !contained {
            problems.push(refuse("include-outside", None));
            continue;
        }
        match read_capped(&located) {
            Ok(content) => {
                total_bytes += content.len() as u64;
                files.push(IncludedFile {
                    path: directive.path.clone(),
                    line: directive.line,
                    content,
                });
            }
            Err(code) => problems.push(refuse(code, None)),
        }
    }

    problems.sort_by_key(|p| p.line.unwrap_or(usize::MAX));
    if !files.is_empty() && total_bytes > MAX_TOTAL_BYTES {
        problems.push(IncludeProblem {
            code: "include-total-size",
            warning: false,
            line: None,
            path: None,
            file: None,
            detail: None,
            other_line: None,
        });
    }

    // Only for a real story folder (the main file carries one of the
    // folder's entry names): a scratch folder of unrelated .ink files is not
    // a story. And only when every INCLUDE resolved: with an error above,
    // "this file isn't included" is usually the same mistake said twice.
    let is_story_folder = [format!("{folder_name}.ink"), "main.ink".to_string(), "story.ink".to_string()]
        .iter()
        .any(|name| name == main_file_name);
    if is_story_folder && problems.is_empty() {
        for ink_file in list_ink_files(story_dir) {
            if ink_file == main_file_name || files.iter().any(|f| f.path == ink_file) {
                continue;
            }
            problems.push(IncludeProblem {
                code: "ink-file-not-included",
                warning: true,
                line: None,
                path: None,
                file: Some(ink_file),
                detail: None,
                other_line: None,
            });
        }
    }

    IncludeResolution { files, problems }
}

// ── Which story does a file belong to ────────────────────────────────────────

/// The main file of a story folder: `<folder>.ink`, then `main.ink`, then
/// `story.ink` (the app's own order). A link is never the main file.
pub fn find_main_ink_file(story_dir: &Path) -> Option<PathBuf> {
    let folder_name = story_dir.file_name()?.to_string_lossy().to_string();
    for name in [format!("{folder_name}.ink"), "main.ink".to_string(), "story.ink".to_string()] {
        let candidate = story_dir.join(&name);
        match std::fs::symlink_metadata(&candidate) {
            Ok(meta) if meta.file_type().is_symlink() => return None,
            Ok(meta) if meta.is_file() => return Some(candidate),
            _ => {}
        }
    }
    None
}

/// For a path the user gave the checker. When it is a chapter of a multi-file
/// story (a main file in a folder above INCLUDEs it), return that story's
/// main file, so the whole story is checked; otherwise `None`.
pub fn story_main_for_chapter(ink_path: &Path) -> Option<PathBuf> {
    let real = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let target = real(ink_path);
    let mut dir = ink_path.parent().filter(|p| !p.as_os_str().is_empty()).map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    for _ in 0..=MAX_FOLDERS {
        // The folder name must be known to find `<folder>.ink`, and a bare
        // "." has none.
        let named_dir = real(&dir);
        if let Some(main) = find_main_ink_file(&named_dir) {
            if real(&main) == target {
                return None;
            }
            if let Ok(source) = std::fs::read_to_string(&main) {
                let main_name = main.file_name()?.to_string_lossy().to_string();
                let resolution = resolve_includes(&named_dir, &main_name, &source);
                if resolution.files.iter().any(|f| real(&named_dir.join(&f.path)) == target) {
                    return Some(main);
                }
            }
        }
        match named_dir.parent() {
            Some(parent) if parent != named_dir => dir = parent.to_path_buf(),
            _ => break,
        }
    }
    None
}

// ── JSON for the checker bundle ──────────────────────────────────────────────

fn json_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for c in value.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn json_opt_string(value: &Option<String>) -> String {
    value.as_deref().map(json_string).unwrap_or_else(|| "null".to_string())
}

fn json_opt_number(value: Option<usize>) -> String {
    value.map(|n| n.to_string()).unwrap_or_else(|| "null".to_string())
}

/// `{"files":[…],"problems":[…]}` in the shape `inkInclude.ts` expects
/// (`StoryIncludes`). Written by hand so this crate needs no JSON dependency.
pub fn resolution_to_json(resolution: &IncludeResolution) -> String {
    let files: Vec<String> = resolution
        .files
        .iter()
        .map(|f| {
            format!(
                "{{\"path\":{},\"line\":{},\"content\":{}}}",
                json_string(&f.path),
                f.line,
                json_string(&f.content)
            )
        })
        .collect();
    let problems: Vec<String> = resolution
        .problems
        .iter()
        .map(|p| {
            format!(
                "{{\"code\":{},\"severity\":{},\"line\":{},\"path\":{},\"file\":{},\"detail\":{},\"other_line\":{}}}",
                json_string(p.code),
                json_string(if p.warning { "warning" } else { "error" }),
                json_opt_number(p.line),
                json_opt_string(&p.path),
                json_opt_string(&p.file),
                json_opt_string(&p.detail),
                json_opt_number(p.other_line),
            )
        })
        .collect();
    format!("{{\"files\":[{}],\"problems\":[{}]}}", files.join(","), problems.join(","))
}
