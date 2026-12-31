//! Character checker: `agentic-story check <character folder>`.
//!
//! The story checker's counterpart for character folders. It runs the app's
//! own loader ([`load_character`]), so every error and warning is exactly
//! what the launcher would show, then adds the checks the loader can't make
//! on its own. The main job is to say when something the author wrote is
//! being IGNORED: a field TOML put inside the wrong table, a field this app
//! version doesn't use, a description with no image, a second definition
//! file, a hand edit to a generated file that will be overwritten.
//!
//! Severities: `error` (the character doesn't load, or is missing a required
//! field), `warning` (it loads, but something written is ignored or won't
//! show), `info` (worth knowing, never a failure). Exit codes match the story
//! checker: 0 clean (or warnings without `--strict`), 1 errors (or warnings
//! under `--strict`), 2 usage or I/O failure.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::character::{
    find_character_toml, load_character, Character, SeriesEntry, GENERATED_SOUL_MARKER,
    KNOWN_OUTFIT_ITEM_KEYS, KNOWN_SERIES_STATE_KEYS, KNOWN_TOP_LEVEL_KEYS,
    KNOWN_TRANSITION_KEYS, MEMORY_MAX,
};

pub const USAGE: &str = "usage: agentic-story check <character folder> [--strict] [--json]\n\
A character folder, a folder of characters (characters/), or a story folder (checks its \
characters/). A path to a character's .toml also works.";

/// How many file names a grouped finding lists before "and N more".
const NAMES_SHOWN: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Error,
    Warning,
    Info,
}

#[derive(Debug, Clone, Serialize)]
pub struct Finding {
    pub severity: Severity,
    /// Stable kebab-case id of the check.
    pub code: &'static str,
    /// File the finding is about, relative to the character folder.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    pub message: String,
    /// The author wrote something the app does not use. An agent should fix
    /// it or tell the user, never drop it silently.
    pub ignored: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CastKind {
    /// `characters/<id>/`, the player's library.
    Library,
    /// `stories/<story>/characters/<id>/`, a story's own cast.
    StoryCast,
}

#[derive(Debug, Clone, Serialize)]
pub struct CharacterReport {
    pub id: String,
    pub dir: String,
    pub kind: CastKind,
    /// The definition file the loader reads, relative to the folder.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub definition: Option<String>,
    pub findings: Vec<Finding>,
}

impl CharacterReport {
    fn count(&self, severity: Severity) -> usize {
        self.findings.iter().filter(|f| f.severity == severity).count()
    }
    fn ignored(&self) -> usize {
        self.findings.iter().filter(|f| f.ignored).count()
    }
}

struct Findings(Vec<Finding>);

impl Findings {
    fn push(
        &mut self,
        severity: Severity,
        code: &'static str,
        file: Option<&str>,
        line: Option<usize>,
        message: impl Into<String>,
        ignored: bool,
    ) {
        self.0.push(Finding {
            severity,
            code,
            file: file.map(str::to_string),
            line,
            message: message.into(),
            ignored,
        });
    }
}

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

/// Resolve a CLI path to the character folders it names.
pub fn collect_targets(path: &Path) -> Result<Vec<PathBuf>, String> {
    if path.is_file() {
        let is_toml = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("toml"));
        if !is_toml {
            return Err(format!("{} is not a character .toml or folder", path.display()));
        }
        let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
        return Ok(vec![parent.to_path_buf()]);
    }
    if !path.is_dir() {
        return Err(format!("not found: {}", path.display()));
    }
    if !root_files_with_ext(path, &["toml"]).is_empty() {
        return Ok(vec![path.to_path_buf()]);
    }
    let container = if path.join("characters").is_dir() {
        path.join("characters")
    } else if dir_name(path) == "characters" {
        path.to_path_buf()
    } else {
        // A folder with no definition: check it as one character, so the
        // loader's "no definition found" error reaches the author.
        return Ok(vec![path.to_path_buf()]);
    };
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(&container)
        .map_err(|e| format!("cannot read {}: {e}", container.display()))?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir() && !dir_name(p).starts_with('.'))
        .collect();
    dirs.sort();
    Ok(dirs)
}

fn dir_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

fn root_files_with_ext(dir: &Path, exts: &[&str]) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.is_file())
                .filter(|p| {
                    p.extension()
                        .is_some_and(|x| exts.iter().any(|e| x.eq_ignore_ascii_case(e)))
                })
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    files
}

/// A story's own cast: `<story>/characters/<id>/`, where `<story>` holds an
/// `.ink` file.
fn cast_kind(dir: &Path) -> CastKind {
    let abs = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    let parent = abs.parent();
    let story = parent.and_then(Path::parent);
    match (parent, story) {
        (Some(p), Some(s)) if dir_name(p) == "characters" && !root_files_with_ext(s, &["ink"]).is_empty() => {
            CastKind::StoryCast
        }
        _ => CastKind::Library,
    }
}

// ---------------------------------------------------------------------------
// One character
// ---------------------------------------------------------------------------

pub fn check_character_dir(dir: &Path) -> CharacterReport {
    let id = {
        let name = dir_name(dir);
        if name.is_empty() {
            dir_name(&std::fs::canonicalize(dir).unwrap_or_default())
        } else {
            name
        }
    };
    let kind = cast_kind(dir);
    let mut out = Findings(Vec::new());

    check_folder_name(&id, kind, &mut out);

    let definition = match find_character_toml(dir) {
        Ok((path, _)) => Some(path),
        Err(e) => {
            if kind == CastKind::StoryCast && root_files_with_ext(dir, &["yml", "yaml"]).is_empty() {
                out.push(
                    Severity::Info,
                    "no-definition-yet",
                    None,
                    None,
                    format!(
                        "No TOML here yet. If the story's CHARACTERS block declares a slot named \
                         '{id}' without `default:`, the app writes {id}.toml here when the story \
                         opens. If it doesn't, this folder is unused."
                    ),
                    false,
                );
            } else {
                out.push(Severity::Error, "load-error", None, None, e, false);
            }
            None
        }
    };
    let definition_rel = definition.as_ref().map(|p| dir_name(p));

    if let (Some(def_path), Some(def_name)) = (&definition, &definition_rel) {
        let content = std::fs::read_to_string(def_path).unwrap_or_default().replace("\r\n", "\n");
        let keys = scan_keys(&content);
        let misplaced = check_misplaced(&keys, def_name, &mut out);

        match load_character(dir) {
            Ok(character) => {
                report_loader_warnings(&character, &keys, &misplaced, def_name, &mut out);
                check_values(&character, &keys, def_name, &mut out);
                check_outfit_images(&character, def_name, &mut out);
                check_images(&character, &mut out);
            }
            Err(e) => {
                let message = e
                    .strip_prefix(&format!("Failed to parse {}: ", def_path.display()))
                    .unwrap_or(&e)
                    .to_string();
                out.push(Severity::Error, "load-error", Some(def_name), None, message, false);
            }
        }

        check_schema_line(&content, def_path, kind, def_name, &mut out);
        check_generated(&content, def_name, &mut out);
        check_extra_definitions(dir, def_name, &mut out);
    }

    check_folder_files(dir, &mut out);

    CharacterReport {
        id,
        dir: dir.display().to_string(),
        kind,
        definition: definition_rel,
        findings: out.0,
    }
}

fn check_folder_name(id: &str, kind: CastKind, out: &mut Findings) {
    let valid_chars = id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_');
    if !valid_chars {
        out.push(
            Severity::Warning,
            "folder-name",
            None,
            None,
            format!(
                "Folder '{id}' is the character's id. Use lowercase letters, digits and \
                 underscores only, so a story's `default: {}` finds it on every system \
                 (folder names are case-sensitive on Linux).",
                id.to_lowercase()
            ),
            false,
        );
    } else if kind == CastKind::Library && id.split('_').filter(|p| !p.is_empty()).count() < 3 {
        out.push(
            Severity::Info,
            "folder-name",
            None,
            None,
            "New library characters are named first_last_<suffix> (sarah_baker_hunter) so \
             two authors' characters don't collide. Don't rename a folder you've already \
             shared or played: the name is the id that saves, stats and stories refer to.",
            false,
        );
    }
}

// ---------------------------------------------------------------------------
// TOML text scan: which table each key line belongs to, with line numbers
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct KeyLine {
    line: usize,
    /// Dotted table path the key belongs to ("" = top level).
    table: String,
    /// Line of that table's header (0 for the top level).
    table_line: usize,
    key: String,
}

/// A light line scanner. It tracks table headers and skips multi-line strings
/// and multi-line arrays, which is all the checker needs to say where a key
/// sits. The real parse is the loader's.
fn scan_keys(content: &str) -> Vec<KeyLine> {
    let mut keys = Vec::new();
    let mut table = String::new();
    let mut table_line = 0;
    let mut in_string: Option<&str> = None;
    let mut array_depth: i32 = 0;

    for (i, raw) in content.lines().enumerate() {
        let line_no = i + 1;
        if let Some(delim) = in_string {
            if raw.matches(delim).count() % 2 == 1 {
                in_string = None;
            }
            continue;
        }
        let line = raw.trim();
        if array_depth > 0 {
            array_depth += bracket_balance(line);
            continue;
        }
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') {
            let header = line.split('#').next().unwrap_or(line).trim();
            let header = header.trim_start_matches('[').trim_end_matches(']').trim();
            table = header.split('.').map(|p| p.trim().trim_matches('"')).collect::<Vec<_>>().join(".");
            table_line = line_no;
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        let key = key.trim().trim_matches('"').trim_matches('\'').to_string();
        let value = value.trim();
        for delim in ["\"\"\"", "'''"] {
            if value.matches(delim).count() % 2 == 1 {
                in_string = Some(delim);
                break;
            }
        }
        if in_string.is_none() && value.starts_with('[') {
            array_depth = bracket_balance(value).max(0);
        }
        keys.push(KeyLine { line: line_no, table: table.clone(), table_line, key });
    }
    keys
}

/// `[` minus `]` outside quoted strings.
fn bracket_balance(text: &str) -> i32 {
    let mut depth = 0;
    let mut quote: Option<char> = None;
    for c in text.chars() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), _) => {}
            (None, '"') | (None, '\'') => quote = Some(c),
            (None, '#') => break,
            (None, '[') => depth += 1,
            (None, ']') => depth -= 1,
            _ => {}
        }
    }
    depth
}

/// Keys that are valid inside a table, by the table's shape.
fn valid_in_table(table: &str) -> Option<&'static [&'static str]> {
    let parts: Vec<&str> = table.split('.').collect();
    match parts.as_slice() {
        ["outfit"] => Some(&["default"]),
        ["outfit", _] => Some(KNOWN_OUTFIT_ITEM_KEYS),
        ["outfit", _, "transition", _] => Some(KNOWN_TRANSITION_KEYS),
        ["outfit", _, n] if n.bytes().all(|b| b.is_ascii_digit()) => Some(KNOWN_SERIES_STATE_KEYS),
        _ => None,
    }
}

/// A top-level field (`personality`, `memory`, …) written below a table
/// header belongs to that table in TOML. Under `[voice_examples]` that is
/// SILENT: it becomes a voice example and the real field is missing.
/// Returns (table, key) pairs so the loader's own "unknown field" warnings
/// for them can be folded into this clearer one.
fn check_misplaced(keys: &[KeyLine], def: &str, out: &mut Findings) -> Vec<(String, String)> {
    let mut misplaced = Vec::new();
    let first_table_line = keys.iter().find(|k| !k.table.is_empty()).map(|k| k.table_line);
    let top_level = |key: &str| keys.iter().any(|k| k.table.is_empty() && k.key == key);
    for k in keys.iter().filter(|k| !k.table.is_empty()) {
        if !KNOWN_TOP_LEVEL_KEYS.contains(&k.key.as_str()) {
            continue;
        }
        if valid_in_table(&k.table).is_some_and(|valid| valid.contains(&k.key.as_str())) {
            continue;
        }
        let missing = if top_level(&k.key) {
            String::new()
        } else {
            format!(", and the character has no `{}`", k.key)
        };
        let effect = match k.table.as_str() {
            "voice_examples" => format!("the app reads it as a voice example named '{}'{missing}", k.key),
            "standing" | "willing" | "familiar" => {
                "ladder keys must be numbers, so the character fails to load".to_string()
            }
            _ => format!("the app never reads it as the character's `{}`{missing}", k.key),
        };
        let fix = match first_table_line {
            Some(line) => format!("Move it above the first [table] header (line {line})."),
            None => "Move it above the first [table] header.".to_string(),
        };
        out.push(
            Severity::Warning,
            "misplaced-field",
            Some(def),
            Some(k.line),
            format!(
                "Ignored: `{}` comes after the [{}] header (line {}), so TOML puts it inside that \
                 table: {effect}. {fix}",
                k.key, k.table, k.table_line
            ),
            true,
        );
        misplaced.push((k.table.clone(), k.key.clone()));
    }
    misplaced
}

// ---------------------------------------------------------------------------
// Loader warnings, values
// ---------------------------------------------------------------------------

fn report_loader_warnings(
    character: &Character,
    keys: &[KeyLine],
    misplaced: &[(String, String)],
    def: &str,
    out: &mut Findings,
) {
    let unknown = regex::Regex::new(r"^(?:\[([^\]]+)\]: )?unknown (?:field|key) '([^']+)'")
        .expect("static regex");
    for warning in &character.warnings {
        if let Some(caps) = unknown.captures(warning) {
            let table = caps.get(1).map(|m| m.as_str()).unwrap_or("").to_string();
            let key = caps[2].to_string();
            if misplaced.iter().any(|(t, k)| *t == table && *k == key) {
                continue;
            }
            let line = keys.iter().find(|k| k.table == table && k.key == key).map(|k| k.line);
            out.push(
                Severity::Warning,
                "unknown-field",
                Some(def),
                line,
                format!("Ignored: {}", warning.replace(" — ignored", "")),
                true,
            );
            continue;
        }
        let field_value = ["pronouns ", "first_name ", "last_name "]
            .iter()
            .find(|p| warning.starts_with(**p));
        let (code, line) = match field_value {
            Some(prefix) => {
                let field = prefix.trim();
                ("invalid-value", keys.iter().find(|k| k.table.is_empty() && k.key == field).map(|k| k.line))
            }
            None if warning.starts_with("both ") => ("duplicate-definition", None),
            None if warning.contains("doesn't match the folder name") => ("definition-name", None),
            None => ("loader-warning", None),
        };
        let ignored = warning.contains("ignor") || warning.contains("can't show");
        let message = if ignored && !warning.starts_with("Ignored") {
            format!("Ignored: {}", warning.replace(" — ignored", ""))
        } else {
            warning.clone()
        };
        out.push(Severity::Warning, code, Some(def), line, message, ignored);
    }
}

fn check_values(character: &Character, keys: &[KeyLine], def: &str, out: &mut Findings) {
    let d = &character.definition;
    let line_of = |key: &str| keys.iter().find(|k| k.table.is_empty() && k.key == key).map(|k| k.line);

    if d.name.trim().is_empty() {
        out.push(Severity::Error, "required-field", Some(def), line_of("name"),
            "`name` is empty. It is the display name on the launcher and the dialogue nameplate.", false);
    }
    if d.personality.trim().is_empty() {
        out.push(
            Severity::Error,
            "required-field",
            Some(def),
            line_of("personality"),
            "`personality` is missing or empty, so the model gets no description of who this \
             character is. Write it as a top-level field, above the first [table] header.",
            false,
        );
    }
    if let Some(memory) = d.memory.filter(|m| *m > MEMORY_MAX) {
        out.push(
            Severity::Warning,
            "out-of-range",
            Some(def),
            line_of("memory"),
            format!("`memory = {memory}` is above the 0–{MEMORY_MAX} scale; the model is told \"{memory}/{MEMORY_MAX}\"."),
            false,
        );
    }
    if d.model.is_some() {
        out.push(
            Severity::Warning,
            "no-effect",
            Some(def),
            line_of("model"),
            "Ignored: `model` is accepted but this version of the app doesn't use it. The player \
             picks the model in the Model Manager.",
            true,
        );
    }
    for (axis, ladder) in [("standing", &d.standing), ("willing", &d.willing)] {
        let Some(bands) = ladder else { continue };
        for band in bands.iter().filter(|b| b.from > 100) {
            let line = keys.iter().find(|k| k.table == axis && k.key == band.from.to_string()).map(|k| k.line);
            out.push(
                Severity::Warning,
                "unreachable-band",
                Some(def),
                line,
                format!("Ignored: the [{axis}] band at {} never applies, because {axis} stops at 100.", band.from),
                true,
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------

fn images_under<'a>(character: &'a Character, folder: &Path) -> impl Iterator<Item = &'a str> + 'a {
    let folder = folder.to_path_buf();
    character
        .images
        .iter()
        .filter(move |img| Path::new(&img.path).starts_with(&folder))
        .map(|img| img.path.as_str())
}

fn check_outfit_images(character: &Character, def: &str, out: &mut Findings) {
    let Some(outfit) = &character.definition.outfit else { return };
    let char_dir = Path::new(&character.path);
    for item in &outfit.items {
        let base = item.folder.clone().unwrap_or_else(|| item.id.clone());
        let states: Vec<_> = item
            .series
            .iter()
            .filter_map(|e| if let SeriesEntry::State(s) = e { Some(s) } else { None })
            .collect();
        if states.is_empty() {
            if images_under(character, &char_dir.join(&base)).next().is_none() {
                out.push(
                    Severity::Warning,
                    "outfit-no-images",
                    Some(def),
                    None,
                    format!(
                        "Outfit '{}' has no images in {base}/. Wearing it can't show the outfit: \
                         add images there{}.",
                        item.id,
                        if item.folder.is_some() { "" } else { ", or set `folder` to where they are" }
                    ),
                    false,
                );
            }
        }
        for state in &states {
            let folder = state.folder.clone().unwrap_or_else(|| format!("{base}/{}", state.state));
            if images_under(character, &char_dir.join(&folder)).next().is_none() {
                out.push(
                    Severity::Warning,
                    "outfit-no-images",
                    Some(def),
                    None,
                    format!(
                        "Outfit '{}' state {} has no images in {folder}/, so that stage can't show.",
                        item.id, state.state
                    ),
                    false,
                );
            }
        }
        for entry in &item.series {
            let SeriesEntry::Transition(t) = entry else { continue };
            let folder = t.folder.clone().unwrap_or_else(|| format!("{base}/t{}", t.transition));
            if images_under(character, &char_dir.join(&folder)).next().is_none() {
                out.push(
                    Severity::Warning,
                    "outfit-no-images",
                    Some(def),
                    None,
                    format!(
                        "Ignored: outfit '{}' transition {} has no images in {folder}/, so it is \
                         skipped at play (its label, prompts and beat_hint never apply).",
                        item.id, t.transition
                    ),
                    true,
                );
            }
        }
    }
}

/// Every scene image should have a description. Without one, the app
/// describes it with the vision model when it first indexes the folder.
fn check_images(character: &Character, out: &mut Findings) {
    let char_dir = Path::new(&character.path);
    let mut undescribed: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for img in &character.images {
        if img.description_path.is_some() {
            continue;
        }
        let rel = relative(char_dir, Path::new(&img.path));
        let folder = rel.rsplit_once('/').map(|(f, _)| f.to_string()).unwrap_or_default();
        undescribed.entry(folder).or_default().push(img.filename.clone());
    }
    for (folder, names) in undescribed {
        let shown = list_names(&names);
        let place = if folder.is_empty() { "the folder root".to_string() } else { format!("{folder}/") };
        out.push(
            Severity::Warning,
            "no-description",
            if folder.is_empty() { None } else { Some(folder.as_str()) },
            None,
            format!(
                "{} image(s) in {place} have no same-name .txt description ({shown}). The media \
                 picker chooses images by their descriptions; without one the app writes its own \
                 with the vision model on first index, which is slower and may miss what the \
                 image is for.",
                names.len()
            ),
            false,
        );
    }
}

fn list_names(names: &[String]) -> String {
    let shown: Vec<&str> = names.iter().take(NAMES_SHOWN).map(String::as_str).collect();
    let more = names.len().saturating_sub(NAMES_SHOWN);
    let mut text = shown.join(", ");
    if more > 0 {
        text.push_str(&format!(", and {more} more"));
    }
    text
}

fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| path.display().to_string())
}

/// Files the app never reads: descriptions with no image, video and audio
/// (character media is images only), descriptions of the launcher thumbnail.
fn check_folder_files(dir: &Path, out: &mut Findings) {
    let mut non_image: Vec<String> = Vec::new();
    let mut has_memories = false;
    let mut media_in_memories: Vec<String> = Vec::new();
    for file in crate::fs::walk_files(dir) {
        let rel = file.relative.as_str();
        if crate::fs::is_memories_path(rel) {
            has_memories = true;
            if crate::fs::is_media_file(&file.path) {
                media_in_memories.push(rel.to_string());
            }
            continue;
        }
        if crate::fs::is_reserved_media_path(rel) {
            continue;
        }
        let name = rel.rsplit('/').next().unwrap_or(rel);
        if name.starts_with('.') {
            continue;
        }
        if crate::fs::is_media_file(&file.path) && !crate::fs::is_image(&file.path) {
            non_image.push(rel.to_string());
            continue;
        }
        let is_txt = file.path.extension().is_some_and(|e| e.eq_ignore_ascii_case("txt"));
        if !is_txt {
            continue;
        }
        match sidecar_target(&file.path) {
            None => out.push(
                Severity::Warning,
                "orphan-description",
                Some(rel),
                None,
                format!(
                    "Ignored: {rel} describes no image. A description is read only when an image \
                     with the same name sits beside it (photo.png + photo.txt, or photo.png.txt). \
                     Rename it to match its image, or remove it if it isn't a description."
                ),
                true,
            ),
            Some(target) => {
                let target_rel = relative(dir, &target);
                if crate::fs::is_reserved_thumbnail(&target_rel) && !target_rel.contains('/') {
                    out.push(
                        Severity::Warning,
                        "orphan-description",
                        Some(rel),
                        None,
                        format!(
                            "Ignored: {rel} describes the launcher thumbnail, which is never \
                             scene media, so the description is never read."
                        ),
                        true,
                    );
                }
            }
        }
    }
    if !non_image.is_empty() {
        out.push(
            Severity::Warning,
            "non-image-media",
            None,
            None,
            format!(
                "Ignored: character media is images only, so {} file(s) are never shown: {}. \
                 Video and audio belong in a story folder.",
                non_image.len(),
                list_names(&non_image)
            ),
            true,
        );
    }
    if !media_in_memories.is_empty() {
        out.push(
            Severity::Warning,
            "media-in-memories",
            Some("memories/"),
            None,
            format!(
                "Ignored: {} media file(s) in memories/ are never shown: {}. That folder holds the \
                 player's data and is left out when sharing. Move them to another folder.",
                media_in_memories.len(),
                list_names(&media_in_memories)
            ),
            true,
        );
    }
    if has_memories {
        out.push(
            Severity::Info,
            "player-data",
            Some("memories/"),
            None,
            "memories/ is the player's data (memory and stats), written by the app as they play. \
             Don't edit it, and leave it out when sharing the character.",
            false,
        );
    }
}

/// The media file a `.txt` describes: `photo.png.txt` → `photo.png`, or
/// `photo.txt` → any media file named `photo.<ext>` in the same folder.
fn sidecar_target(txt: &Path) -> Option<PathBuf> {
    let stem = txt.file_stem()?.to_string_lossy().to_string();
    let folder = txt.parent()?;
    let direct = folder.join(&stem);
    if Path::new(&stem).extension().is_some() && direct.is_file() && crate::fs::is_media_file(&direct) {
        return Some(direct);
    }
    std::fs::read_dir(folder).ok()?.flatten().map(|e| e.path()).find(|p| {
        p.is_file()
            && crate::fs::is_media_file(p)
            && p.file_stem().is_some_and(|s| s.to_string_lossy() == stem)
    })
}

// ---------------------------------------------------------------------------
// Definition file hygiene
// ---------------------------------------------------------------------------

fn check_schema_line(content: &str, def_path: &Path, kind: CastKind, def: &str, out: &mut Findings) {
    let expected = match kind {
        CastKind::Library => "../character.schema.json",
        CastKind::StoryCast => "../../../../characters/character.schema.json",
    };
    let first = content.lines().next().unwrap_or("").trim();
    let Some(path) = first.strip_prefix("#:schema") else {
        out.push(
            Severity::Warning,
            "schema-line",
            Some(def),
            Some(1),
            format!(
                "The first line should be `#:schema {expected}`. With the Even Better TOML editor \
                 extension it gives autocomplete and flags mistakes as you type."
            ),
            false,
        );
        return;
    };
    let path = path.trim();
    let resolved = def_path.parent().unwrap_or(Path::new(".")).join(path);
    if !resolved.is_file() {
        out.push(
            Severity::Warning,
            "schema-line",
            Some(def),
            Some(1),
            format!("`#:schema {path}` points at no file. From this folder it is `#:schema {expected}`."),
            false,
        );
    }
}

fn check_generated(content: &str, def: &str, out: &mut Findings) {
    let Some(start) = content.find(GENERATED_SOUL_MARKER) else { return };
    let marker_line = content[..start].matches('\n').count() + 1;
    if marker_line > 3 {
        return;
    }
    let Some(recorded) = super::character::generated_marker_hash(content) else { return };
    let body = content[start..].split_once('\n').map(|(_, rest)| rest).unwrap_or("");
    let actual = blake3::hash(body.as_bytes()).to_hex().to_string();
    if actual == recorded {
        out.push(
            Severity::Info,
            "generated",
            Some(def),
            Some(marker_line),
            "This file is generated from the story's CHARACTERS block. Edit the block, not this file.",
            false,
        );
    } else {
        out.push(
            Severity::Warning,
            "generated-edited",
            Some(def),
            Some(marker_line),
            format!(
                "This file is generated from the story's CHARACTERS block and has been edited by \
                 hand. The edits are thrown away the next time the block changes. Move them into \
                 the block, or delete the marker line (line {marker_line}) to make this file yours \
                 (the block's personality is then ignored)."
            ),
            false,
        );
    }
}

/// Root-level definition-looking files the loader doesn't read. (Both
/// `<id>.toml` and `character.toml` is the loader's own warning.)
fn check_extra_definitions(dir: &Path, def: &str, out: &mut Findings) {
    let id = dir_name(&std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf()));
    for file in root_files_with_ext(dir, &["toml", "yml", "yaml"]) {
        let name = dir_name(&file);
        if name == def || (name == "character.toml" && def == format!("{id}.toml")) {
            continue;
        }
        let why = if name.ends_with(".toml") {
            format!("only {def} is read as this character's definition")
        } else {
            format!("definitions are TOML, and {def} is the one read")
        };
        out.push(
            Severity::Warning,
            "extra-definition",
            Some(&name),
            None,
            format!("Ignored: {name} is never read: {why}. Merge anything you need into {def}."),
            true,
        );
    }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct JsonReport<'a> {
    target: &'a str,
    strict: bool,
    characters: &'a [CharacterReport],
    errors: usize,
    warnings: usize,
    infos: usize,
    ignored: usize,
    #[serde(rename = "exitCode")]
    exit_code: i32,
}

pub fn exit_code(reports: &[CharacterReport], strict: bool) -> i32 {
    let errors: usize = reports.iter().map(|r| r.count(Severity::Error)).sum();
    let warnings: usize = reports.iter().map(|r| r.count(Severity::Warning)).sum();
    if errors > 0 || (strict && warnings > 0) {
        1
    } else {
        0
    }
}

pub fn format_report(reports: &[CharacterReport], strict: bool) -> String {
    let mut lines = Vec::new();
    for r in reports {
        for f in &r.findings {
            let mut loc = r.dir.clone();
            if let Some(file) = &f.file {
                loc = format!("{}/{}", loc.trim_end_matches('/'), file);
            }
            if let Some(line) = f.line {
                loc = format!("{loc}:{line}");
            }
            let severity = match f.severity {
                Severity::Error => "ERROR",
                Severity::Warning => "WARNING",
                Severity::Info => "INFO",
            };
            lines.push(format!("{severity} [{}] {loc}: {}", f.code, f.message));
        }
        let (e, w, i) = (r.count(Severity::Error), r.count(Severity::Warning), r.count(Severity::Info));
        let verdict = if exit_code(std::slice::from_ref(r), strict) != 0 {
            "FAIL".to_string()
        } else if w > 0 {
            format!("PASS with {w} warning(s)")
        } else {
            "PASS".to_string()
        };
        let ignored = r.ignored();
        let ignored_note = if ignored > 0 {
            format!(" — {ignored} thing(s) written here are being ignored (marked \"Ignored:\")")
        } else {
            String::new()
        };
        lines.push(format!(
            "{}: {verdict} — errors={e}, warnings={w}, info={i}{}{ignored_note}",
            r.dir,
            if strict { " (strict)" } else { "" }
        ));
    }
    if reports.len() > 1 {
        let failed = reports.iter().filter(|r| exit_code(std::slice::from_ref(r), strict) != 0).count();
        lines.push(format!("{} character(s) checked, {failed} failed", reports.len()));
    }
    lines.join("\n")
}

/// `agentic-story check <character path> [--strict] [--json]`. `args`
/// excludes the leading `check`.
pub fn run_cli(args: &[String]) -> i32 {
    let strict = args.iter().any(|a| a == "--strict");
    let json = args.iter().any(|a| a == "--json");
    let paths: Vec<&String> = args.iter().filter(|a| !a.starts_with("--")).collect();
    if paths.len() != 1 {
        eprintln!("{USAGE}");
        return 2;
    }
    let target = paths[0].as_str();
    let dirs = match collect_targets(Path::new(target)) {
        Ok(d) if d.is_empty() => {
            eprintln!("agentic-story check: no character folders in {target}");
            return 2;
        }
        Ok(d) => d,
        Err(e) => {
            eprintln!("agentic-story check: {e}");
            return 2;
        }
    };
    let reports: Vec<CharacterReport> = dirs.iter().map(|d| check_character_dir(d)).collect();
    let code = exit_code(&reports, strict);
    if json {
        let count = |s: Severity| reports.iter().map(|r| r.count(s)).sum();
        let report = JsonReport {
            target,
            strict,
            characters: &reports,
            errors: count(Severity::Error),
            warnings: count(Severity::Warning),
            infos: count(Severity::Info),
            ignored: reports.iter().map(CharacterReport::ignored).sum(),
            exit_code: code,
        };
        println!("{}", serde_json::to_string(&report).unwrap_or_default());
    } else {
        println!("{}", format_report(&reports, strict));
    }
    code
}

/// True when a `check` argument names character content rather than a story:
/// a folder, or a `.toml` file.
pub fn is_character_target(args: &[String]) -> bool {
    args.iter().find(|a| !a.starts_with("--")).is_some_and(|a| {
        let p = Path::new(a);
        p.is_dir() || p.extension().is_some_and(|e| e.eq_ignore_ascii_case("toml"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const SCHEMA_LINE: &str = "#:schema ../character.schema.json\n";

    fn library_char(root: &Path, id: &str, toml: &str) -> PathBuf {
        let chars = root.join("characters");
        std::fs::create_dir_all(chars.join(id)).unwrap();
        std::fs::write(chars.join("character.schema.json"), "{}").unwrap();
        std::fs::write(chars.join(id).join("character.toml"), format!("{SCHEMA_LINE}{toml}")).unwrap();
        chars.join(id)
    }

    fn codes(report: &CharacterReport) -> Vec<&'static str> {
        report.findings.iter().map(|f| f.code).collect()
    }

    const MINIMAL: &str = "name = \"Mara\"\npersonality = \"A harbor pilot.\"\n";

    #[test]
    fn clean_character_has_only_the_folder_name_info() {
        let tmp = tempdir().unwrap();
        let dir = library_char(tmp.path(), "mara_quinn_harbor", MINIMAL);
        let report = check_character_dir(&dir);
        assert!(report.findings.is_empty(), "{:#?}", report.findings);
        assert_eq!(report.definition.as_deref(), Some("character.toml"));
    }

    #[test]
    fn field_after_voice_examples_is_reported_as_ignored() {
        let tmp = tempdir().unwrap();
        let toml = "name = \"Mara\"\n[voice_examples]\ngreeting = \"Hi.\"\npersonality = \"\"\"\nA pilot.\n\"\"\"\n";
        let dir = library_char(tmp.path(), "mara_quinn_harbor", toml);
        let report = check_character_dir(&dir);
        let misplaced = report.findings.iter().find(|f| f.code == "misplaced-field").expect("misplaced");
        assert!(misplaced.ignored);
        assert_eq!(misplaced.line, Some(5));
        assert!(misplaced.message.contains("voice example named 'personality'"), "{}", misplaced.message);
        assert!(misplaced.message.contains("has no `personality`"), "{}", misplaced.message);
        // The loader accepted it as a voice example, so personality is empty.
        assert!(codes(&report).contains(&"required-field"));
    }

    #[test]
    fn misplaced_field_folds_the_loaders_unknown_field_warning() {
        let tmp = tempdir().unwrap();
        let toml = format!("{MINIMAL}[patterns]\nfailure_handling = [\"x\"]\nmemory = 8\n");
        let dir = library_char(tmp.path(), "mara_quinn_harbor", &toml);
        let report = check_character_dir(&dir);
        assert_eq!(codes(&report), vec!["misplaced-field"], "{:#?}", report.findings);
    }

    #[test]
    fn unknown_field_and_model_are_ignored_with_lines() {
        let tmp = tempdir().unwrap();
        let toml = format!("{MINIMAL}mood = \"grim\"\nmodel = \"x\"\n");
        let dir = library_char(tmp.path(), "mara_quinn_harbor", &toml);
        let report = check_character_dir(&dir);
        let unknown = report.findings.iter().find(|f| f.code == "unknown-field").unwrap();
        assert!(unknown.ignored && unknown.line == Some(4), "{unknown:?}");
        let model = report.findings.iter().find(|f| f.code == "no-effect").unwrap();
        assert!(model.ignored && model.line == Some(5), "{model:?}");
    }

    #[test]
    fn multiline_strings_and_arrays_do_not_confuse_the_scanner() {
        let tmp = tempdir().unwrap();
        let toml = "name = \"Mara\"\npersonality = \"\"\"\nmemory = 3 is just prose here\n\"\"\"\n\
                    [boundaries]\nwill_do = [\n  \"name = fine\",\n]\n";
        let dir = library_char(tmp.path(), "mara_quinn_harbor", toml);
        let report = check_character_dir(&dir);
        assert!(report.findings.is_empty(), "{:#?}", report.findings);
    }

    #[test]
    fn invalid_pronouns_are_reported_as_ignored() {
        let tmp = tempdir().unwrap();
        let toml = format!("{MINIMAL}pronouns = \"she/her/{{x}}\"\n");
        let dir = library_char(tmp.path(), "mara_quinn_harbor", &toml);
        let report = check_character_dir(&dir);
        let f = report.findings.iter().find(|f| f.code == "invalid-value").expect("invalid-value");
        assert!(f.ignored && f.line == Some(4), "{f:?}");
    }

    #[test]
    fn images_without_descriptions_are_grouped_per_folder() {
        let tmp = tempdir().unwrap();
        let dir = library_char(tmp.path(), "mara_quinn_harbor", MINIMAL);
        for f in ["a.png", "b.png", "a.txt", "thumbnail.jpg"] {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
        std::fs::create_dir_all(dir.join("coat")).unwrap();
        std::fs::write(dir.join("coat/c.jpg"), b"x").unwrap();
        let report = check_character_dir(&dir);
        let missing: Vec<_> = report.findings.iter().filter(|f| f.code == "no-description").collect();
        assert_eq!(missing.len(), 2, "{missing:#?}");
        assert!(missing[0].message.contains("b.png") && !missing[0].message.contains("thumbnail"));
        assert_eq!(missing[1].file.as_deref(), Some("coat"));
    }

    #[test]
    fn orphan_descriptions_video_and_thumbnail_text_are_ignored() {
        let tmp = tempdir().unwrap();
        let dir = library_char(tmp.path(), "mara_quinn_harbor", MINIMAL);
        for f in ["gone.txt", "clip.mp4", "thumbnail.png", "thumbnail.txt", "a.png", "a.png.txt"] {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
        let report = check_character_dir(&dir);
        let orphans: Vec<_> = report.findings.iter().filter(|f| f.code == "orphan-description").collect();
        assert_eq!(orphans.len(), 2, "{:#?}", report.findings);
        assert!(report.findings.iter().any(|f| f.code == "non-image-media" && f.ignored));
    }

    #[test]
    fn media_dropped_into_memories_is_reported_as_ignored() {
        let tmp = tempdir().unwrap();
        let dir = library_char(tmp.path(), "mara_quinn_harbor", MINIMAL);
        std::fs::create_dir_all(dir.join("memories")).unwrap();
        // The app's own files are not a finding.
        std::fs::write(dir.join("memories/memory.mv2"), b"x").unwrap();
        std::fs::write(dir.join("memories/state.yml"), b"version: 1\n").unwrap();
        let report = check_character_dir(&dir);
        assert_eq!(codes(&report), vec!["player-data"], "{:#?}", report.findings);

        std::fs::write(dir.join("memories/portrait.png"), b"x").unwrap();
        let report = check_character_dir(&dir);
        let stray = report.findings.iter().find(|f| f.code == "media-in-memories").expect("media-in-memories");
        assert!(stray.ignored && stray.message.contains("memories/portrait.png"), "{stray:?}");
    }

    #[test]
    fn outfits_without_images_are_reported() {
        let tmp = tempdir().unwrap();
        let toml = format!(
            "{MINIMAL}[outfit.coat]\nprompt = \"grey coat\"\n\
             [outfit.suit]\nprompt = \"suit\"\n\
             [outfit.suit.1]\nprompt = \"neat\"\n[outfit.suit.2]\nprompt = \"torn\"\n\
             [outfit.suit.transition.2]\nprompts = [\"tearing\"]\n"
        );
        let dir = library_char(tmp.path(), "mara_quinn_harbor", &toml);
        std::fs::create_dir_all(dir.join("suit/1")).unwrap();
        std::fs::write(dir.join("suit/1/a.png"), b"x").unwrap();
        std::fs::write(dir.join("suit/1/a.txt"), b"x").unwrap();
        let report = check_character_dir(&dir);
        let outfit: Vec<_> = report.findings.iter().filter(|f| f.code == "outfit-no-images").collect();
        assert_eq!(outfit.len(), 3, "{outfit:#?}");
        assert!(outfit[0].message.contains("'coat'"));
        assert!(outfit[1].message.contains("state 2"));
        assert!(outfit[2].ignored && outfit[2].message.contains("transition 2"));
    }

    #[test]
    fn extra_definitions_and_both_names() {
        let tmp = tempdir().unwrap();
        let dir = library_char(tmp.path(), "mara_quinn_harbor", MINIMAL);
        std::fs::write(dir.join("mara_quinn_harbor.toml"), format!("{SCHEMA_LINE}{MINIMAL}")).unwrap();
        std::fs::write(dir.join("notes.toml"), "x = 1").unwrap();
        let report = check_character_dir(&dir);
        assert_eq!(report.definition.as_deref(), Some("mara_quinn_harbor.toml"));
        let c = codes(&report);
        assert!(c.contains(&"duplicate-definition"), "{c:?}");
        let extra: Vec<_> = report.findings.iter().filter(|f| f.code == "extra-definition").collect();
        assert_eq!(extra.len(), 1, "{extra:#?}");
        assert_eq!(extra[0].file.as_deref(), Some("notes.toml"));
    }

    #[test]
    fn schema_line_missing_or_broken() {
        let tmp = tempdir().unwrap();
        let dir = library_char(tmp.path(), "mara_quinn_harbor", MINIMAL);
        std::fs::write(dir.join("character.toml"), MINIMAL).unwrap();
        assert!(codes(&check_character_dir(&dir)).contains(&"schema-line"));
        std::fs::write(dir.join("character.toml"), format!("#:schema ../../nope.json\n{MINIMAL}")).unwrap();
        assert!(codes(&check_character_dir(&dir)).contains(&"schema-line"));
    }

    #[test]
    fn folder_names() {
        let tmp = tempdir().unwrap();
        let dir = library_char(tmp.path(), "sarah_Baker_base", MINIMAL);
        let report = check_character_dir(&dir);
        assert_eq!(report.findings[0].severity, Severity::Warning);
        assert!(report.findings[0].message.contains("sarah_baker_base"));
        let short = library_char(tmp.path(), "mara", MINIMAL);
        assert_eq!(check_character_dir(&short).findings[0].severity, Severity::Info);
    }

    #[test]
    fn load_errors_and_out_of_range_values() {
        let tmp = tempdir().unwrap();
        let dir = library_char(tmp.path(), "mara_quinn_harbor", "name = \"Mara\"\npersonality = \"x\"\n[standing]\n0 = \"meh\"\n");
        let report = check_character_dir(&dir);
        assert_eq!(report.findings[0].severity, Severity::Error);
        assert_eq!(exit_code(&[report], false), 1);

        let dir = library_char(
            tmp.path(),
            "ben_quinn_harbor",
            "name = \"Ben\"\npersonality = \"x\"\nmemory = 15\n[willing]\n-100 = \"no\"\n150 = \"never\"\n",
        );
        let report = check_character_dir(&dir);
        let c = codes(&report);
        assert!(c.contains(&"out-of-range") && c.contains(&"unreachable-band"), "{c:?}");
        let band = report.findings.iter().find(|f| f.code == "unreachable-band").unwrap();
        assert_eq!(band.line, Some(7));
        assert_eq!(exit_code(&[report.clone()], false), 0);
        assert_eq!(exit_code(&[report], true), 1);
    }

    #[test]
    fn story_cast_generated_files() {
        let tmp = tempdir().unwrap();
        let story = tmp.path().join("stories/museum");
        std::fs::create_dir_all(&story).unwrap();
        std::fs::write(story.join("museum.ink"), "Hi.").unwrap();
        std::fs::create_dir_all(tmp.path().join("characters")).unwrap();
        std::fs::write(tmp.path().join("characters/character.schema.json"), "{}").unwrap();
        let slot = crate::modules::InlineSlotInput {
            slot: "guide".into(),
            personality: Some("A grumpy guide.".into()),
            ..Default::default()
        };
        crate::modules::materialize_inline_character(&story, &slot).unwrap();
        let dir = story.join("characters/guide");
        let report = check_character_dir(&dir);
        assert_eq!(report.kind, CastKind::StoryCast);
        assert_eq!(codes(&report), vec!["generated"], "{:#?}", report.findings);

        let path = dir.join("guide.toml");
        let edited = std::fs::read_to_string(&path).unwrap() + "temperature = 0.3\n";
        std::fs::write(&path, edited).unwrap();
        assert_eq!(codes(&check_character_dir(&dir)), vec!["generated-edited"]);

        // A slot folder that only ships images yet.
        std::fs::create_dir_all(story.join("characters/barkeep")).unwrap();
        let report = check_character_dir(&story.join("characters/barkeep"));
        assert_eq!(codes(&report), vec!["no-definition-yet"]);
        assert_eq!(collect_targets(&story).unwrap().len(), 2);
    }

    #[test]
    fn library_folder_without_definition_is_an_error() {
        let tmp = tempdir().unwrap();
        let dir = tmp.path().join("characters/mara_quinn_harbor");
        std::fs::create_dir_all(&dir).unwrap();
        let report = check_character_dir(&dir);
        assert_eq!(codes(&report), vec!["load-error"]);
    }

    /// The editor schema (characters/character.schema.json) and the loader
    /// must accept the same fields, or the editor and the checker disagree.
    #[test]
    fn editor_schema_matches_the_loader() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let schema: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(root.join("characters/character.schema.json")).unwrap(),
        )
        .unwrap();
        let keys = |v: &serde_json::Value| -> Vec<String> {
            let mut k: Vec<String> = v["properties"].as_object().unwrap().keys().cloned().collect();
            k.sort();
            k
        };
        let sorted = |list: &[&str]| -> Vec<String> {
            let mut k: Vec<String> = list.iter().map(|s| s.to_string()).collect();
            k.sort();
            k
        };
        use super::super::character::{KNOWN_BOUNDARY_KEYS, KNOWN_PATTERN_KEYS};
        assert_eq!(keys(&schema), sorted(KNOWN_TOP_LEVEL_KEYS), "top-level fields");
        assert_eq!(keys(&schema["properties"]["patterns"]), sorted(KNOWN_PATTERN_KEYS));
        assert_eq!(keys(&schema["properties"]["boundaries"]), sorted(KNOWN_BOUNDARY_KEYS));
        let defs = &schema["definitions"];
        assert_eq!(keys(&defs["outfit"]), sorted(KNOWN_OUTFIT_ITEM_KEYS), "[outfit.<name>]");
        assert_eq!(keys(&defs["state"]), sorted(KNOWN_SERIES_STATE_KEYS), "[outfit.<name>.<N>]");
        assert_eq!(keys(&defs["transition"]), sorted(KNOWN_TRANSITION_KEYS), "transition");
        assert_eq!(schema["properties"]["memory"]["maximum"], MEMORY_MAX as u64);
    }

    /// Every key list the checker reads must be accepted by the loader's
    /// parsers without a warning (the parsers match on literal names).
    #[test]
    fn known_key_lists_match_the_parsers() {
        let toml = "name = \"M\"\npersonality = \"x\"\n\
            [outfit.suit]\nlabel = \"l\"\nprompt = \"p\"\ntags = [\"t\"]\nfolder = \"f\"\nbeat_hint = \"b\"\nfits = \"f\"\n\
            [outfit.suit.1]\nlabel = \"l\"\nprompt = \"p\"\nbeat_hint = \"b\"\nfolder = \"f\"\n\
            [outfit.suit.2]\nprompt = \"p\"\n\
            [outfit.suit.transition.2]\nlabel = \"l\"\nbeat_hint = \"b\"\nprompts = [\"p\"]\nfolder = \"f\"\n";
        let (_, warnings) = super::super::character::parse_character_toml(toml).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
    }

    /// Every character in the repository loads (no errors). The shipped
    /// ones (the bundled library characters and the `_` samples' casts) are
    /// strict-clean: they are what authors copy. Test fixtures and stubs may
    /// warn (outfits whose images were never drawn, …).
    #[test]
    fn repository_characters_check_clean() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let mut dirs = collect_targets(&root.join("characters")).unwrap();
        let mut stories: Vec<PathBuf> = std::fs::read_dir(root.join("stories"))
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.join("characters").is_dir())
            .collect();
        stories.sort();
        for story in stories {
            dirs.extend(collect_targets(&story).unwrap());
        }
        let shipped = |dir: &Path| {
            let story = dir.parent().and_then(Path::parent).map(dir_name).unwrap_or_default();
            ["aria_vale_base", "sarah_baker_base"].contains(&dir_name(dir).as_str())
                || story.starts_with('_')
        };
        let failing: Vec<CharacterReport> = dirs
            .iter()
            .map(|d| (shipped(d), check_character_dir(d)))
            .filter(|(strict, r)| exit_code(std::slice::from_ref(r), *strict) != 0)
            .map(|(_, r)| r)
            .collect();
        assert!(failing.is_empty(), "{}", format_report(&failing, true));
    }
}
