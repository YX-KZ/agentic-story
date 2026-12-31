//! Story module loader
//!
//! Parses Ink story files for metadata and discovers media assets.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// The oldest schema a story may declare. The 1.x headers are the 2.0 beta:
/// they load and mean exactly what 2.0 means (1.x is a strict subset).
pub const MIN_SUPPORTED_AGENTIC_INK_SCHEMA: &str = "1.0";
/// 2.0: the first public baseline. Later additions are additive 2.x minors.
pub const MAX_SUPPORTED_AGENTIC_INK_SCHEMA: &str = "2.0";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ScriptSchemaStatus {
    Supported,
    AssumedSupported,
    TooOld,
    Future,
    Invalid,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ScriptSchemaCompatibility {
    pub status: ScriptSchemaStatus,
    pub requested: Option<String>,
    pub effective: Option<String>,
    pub minimum_supported: String,
    pub maximum_supported: String,
    pub message: String,
    pub detail: Option<String>,
}

impl Default for ScriptSchemaCompatibility {
    fn default() -> Self {
        Self {
            status: ScriptSchemaStatus::AssumedSupported,
            requested: None,
            effective: Some(MAX_SUPPORTED_AGENTIC_INK_SCHEMA.to_string()),
            minimum_supported: MIN_SUPPORTED_AGENTIC_INK_SCHEMA.to_string(),
            maximum_supported: MAX_SUPPORTED_AGENTIC_INK_SCHEMA.to_string(),
            message: format!(
                "No Agentic Ink schema declared; assuming {MAX_SUPPORTED_AGENTIC_INK_SCHEMA}."
            ),
            detail: Some(format!(
                "Add VAR _agentic_ink_schema = \"{MAX_SUPPORTED_AGENTIC_INK_SCHEMA}\" to the story metadata."
            )),
        }
    }
}

/// A media asset associated with a story
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoryMedia {
    /// Filename of the media
    pub filename: String,
    /// Full path to the media file
    pub path: String,
    /// Path to the description .txt file (if exists). The text itself is not
    /// read at load — `read_media_descriptions` fetches it for the few
    /// candidates a search or `# shot:` actually considers (lazy descriptions,
    /// 2026-10-03), so a 10k-image library costs one stat per image here, not
    /// one read.
    pub description_path: Option<String>,
    /// Media type
    pub media_type: MediaType,
}

/// Type of media asset
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum MediaType {
    Image,
    Audio,
    Video,
}

/// Story metadata extracted from Ink VAR declarations
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StoryMetadata {
    /// Story title
    pub title: Option<String>,
    /// Description
    pub description: Option<String>,
    /// Author
    pub author: Option<String>,
    /// Version
    pub version: Option<String>,
    /// Agentic Story Ink schema version used to interpret the script
    pub agentic_ink_schema: Option<String>,
    /// Compatibility status for the requested Agentic Story Ink schema
    pub schema_compatibility: ScriptSchemaCompatibility,
    /// Tags (comma-separated in source)
    pub tags: Vec<String>,
    /// Estimated play time in minutes
    pub estimated_minutes: Option<u32>,
    /// Compatible character IDs (comma-separated in source)
    pub compatible_characters: Vec<String>,
    /// Content warnings (comma-separated in source)
    pub content_warnings: Vec<String>,
    /// Story direction/tone guidance for LLM
    pub direction: Option<String>,
    /// Required game engine (if specified)
    pub game_engine: Option<String>,
    /// Preferred chat/game LLM download URL for this story.
    pub llm_url: Option<String>,
    /// Optional SHA-256 of the author-tested LLM file.
    pub llm_sha256: Option<String>,
    /// `VAR _secret_cast = true`: the launcher keeps the whole cast list
    /// behind its spoiler gate. Absent/false = cast shown openly.
    #[serde(default)]
    pub secret_cast: bool,
    /// `VAR _memory_scope = "..."`: story-wide recall scope (the runtime
    /// reads it via the engine; parsed here so the launcher and the engine
    /// read the same metadata key set — see STORY_METADATA_VARS).
    #[serde(default)]
    pub memory_scope: Option<String>,
    /// `VAR _memory_outcome = "..."`: where session outcomes are recorded.
    #[serde(default)]
    pub memory_outcome: Option<String>,
}

/// One file a story's main file INCLUDEs (`src/lib/inkInclude.ts`
/// `StoryIncludeFile`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct StoryInclude {
    /// The path as written after `INCLUDE`, relative to the story folder.
    pub path: String,
    /// 1-based line of the INCLUDE in the main file.
    pub line: usize,
    pub content: String,
}

/// One refused INCLUDE, or the unused-file warning (`inkInclude.ts`
/// `StoryIncludeProblem`). The message text is built on the frontend from
/// `code`; nothing here names an absolute path.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct StoryIncludeProblem {
    pub code: String,
    /// `"error"` or `"warning"`.
    pub severity: String,
    pub line: Option<usize>,
    pub path: Option<String>,
    pub file: Option<String>,
    pub detail: Option<String>,
    pub other_line: Option<usize>,
}

/// Loaded story with metadata
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Story {
    /// Story ID (folder name)
    pub id: String,
    /// Path to story folder
    pub path: String,
    /// Path to main Ink file
    pub ink_path: String,
    /// Raw Ink content of the MAIN file. The files it INCLUDEs are in
    /// `includes`.
    pub ink_content: String,
    /// The files the main file INCLUDEs, resolved, checked and read by
    /// `agentic_checker::include`. Empty for a single-file story.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub includes: Vec<StoryInclude>,
    /// INCLUDE lines that were refused (a code, never the file's content),
    /// plus the warning for an `.ink` file no INCLUDE names. The frontend
    /// turns the errors into compile errors; the story does not load.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub include_problems: Vec<StoryIncludeProblem>,
    /// `"blake3:<hex>"` of the story source as read from disk
    /// ([`story_content_hash`], covering every included file). Saves record
    /// it so a load can tell that the author changed the story since the
    /// save was made.
    pub content_hash: String,
    /// Extracted metadata
    pub metadata: StoryMetadata,
    /// Media assets
    pub media: Vec<StoryMedia>,
}

/// Story index entry (lightweight for listing)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoryIndexEntry {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub path: String,
    pub agentic_ink_schema: Option<String>,
    pub schema_compatibility: ScriptSchemaCompatibility,
    pub tags: Vec<String>,
    pub compatible_characters: Vec<String>,
    pub estimated_minutes: Option<u32>,
    pub content_warnings: Vec<String>,
    /// See [`StoryMetadata::secret_cast`].
    #[serde(default)]
    pub secret_cast: bool,
    pub media_count: usize,
    /// Absolute path of the reserved `thumbnail.<ext>` at the story ROOT
    /// (the scene-media walk skips it). Launcher card art only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
    /// Why the story failed to load, when it did. A broken story still gets a
    /// launcher card (disabled, with this message) instead of silently
    /// vanishing from the list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Load a story from a directory
pub fn load_story(story_dir: &Path) -> Result<Story, String> {
    let id = story_dir
        .file_name()
        .ok_or_else(|| "Invalid story directory".to_string())?
        .to_string_lossy()
        .to_string();

    // Find the Ink file
    let ink_path = find_story_ink(story_dir)?;

    // Read Ink content
    let ink_content = std::fs::read_to_string(&ink_path)
        .map_err(|e| format!("Failed to read {}: {}", ink_path.display(), e))?;

    // Extract metadata
    let metadata = extract_metadata(&ink_content);

    // Discover media
    let media = discover_media(story_dir)?;

    // Multi-file stories: resolve, check and read what the main file
    // INCLUDEs. Every path is story-supplied and is confined to this folder
    // by `agentic_checker::include` (no links, exact spelling, canonical
    // containment); a refused INCLUDE becomes a problem, never a read.
    let main_file_name = ink_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let resolution =
        agentic_checker::include::resolve_includes(story_dir, &main_file_name, &ink_content);
    let includes: Vec<StoryInclude> = resolution
        .files
        .into_iter()
        .map(|f| StoryInclude { path: f.path, line: f.line, content: f.content })
        .collect();
    let include_problems: Vec<StoryIncludeProblem> = resolution
        .problems
        .into_iter()
        .map(|p| StoryIncludeProblem {
            code: p.code.to_string(),
            severity: if p.warning { "warning" } else { "error" }.to_string(),
            line: p.line,
            path: p.path,
            file: p.file,
            detail: p.detail,
            other_line: p.other_line,
        })
        .collect();

    let content_hash = story_content_hash_with_includes(&ink_content, &includes);

    Ok(Story {
        id,
        path: story_dir.display().to_string(),
        ink_path: ink_path.display().to_string(),
        ink_content,
        includes,
        include_problems,
        content_hash,
        metadata,
        media,
    })
}

/// Content hash of a story's Ink source, as recorded in save files
/// (`versions.story_hash`) to detect "the author changed the story since this
/// save". Hashes the RAW source the author wrote, not the preprocessed or
/// compiled form: those also change when the app's preprocessor/compiler
/// changes, which would flag every save after every app update — the app
/// version is recorded separately for that. Line endings (CRLF → LF) and a
/// leading UTF-8 BOM are normalized so a git checkout on another OS doesn't
/// read as an edit. This is the hash of a single-file story; a story that
/// INCLUDEs other files uses [`story_content_hash_with_includes`].
pub fn story_content_hash(ink_content: &str) -> String {
    let mut hasher = blake3::Hasher::new();
    hash_normalized_ink(&mut hasher, ink_content);
    format!("blake3:{}", hasher.finalize().to_hex())
}

/// Feed `text` to the hasher with a leading BOM dropped and CRLF as LF.
/// Returns the number of bytes fed.
fn hash_normalized_ink(hasher: &mut blake3::Hasher, text: &str) -> u64 {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut fed = 0u64;
    let mut rest = text;
    while let Some(i) = rest.find("\r\n") {
        hasher.update(rest[..i].as_bytes());
        hasher.update(b"\n");
        fed += i as u64 + 1;
        rest = &rest[i + 2..];
    }
    hasher.update(rest.as_bytes());
    fed + rest.len() as u64
}

/// The story hash for a main file plus the files it INCLUDEs, so an edit to
/// any chapter is recognized as "the story changed".
///
/// With no included files the result is exactly [`story_content_hash`] of the
/// main file: every save made before multi-file stories existed keeps
/// matching. With included files, the main text is followed by one frame per
/// file, sorted by path: a marker, the path, and the byte length of the
/// file's normalized text ahead of that text. The length prefix keeps two
/// different file sets from ever feeding the hasher the same bytes. The
/// order of the INCLUDE lines is already covered: they are part of the main
/// text.
pub fn story_content_hash_with_includes(ink_content: &str, includes: &[StoryInclude]) -> String {
    if includes.is_empty() {
        return story_content_hash(ink_content);
    }
    let mut hasher = blake3::Hasher::new();
    hash_normalized_ink(&mut hasher, ink_content);
    let mut sorted: Vec<&StoryInclude> = includes.iter().collect();
    sorted.sort_by(|a, b| a.path.cmp(&b.path));
    for include in sorted {
        // The length comes first, so the text is hashed on its own to learn it.
        let mut text_hasher = blake3::Hasher::new();
        let length = hash_normalized_ink(&mut text_hasher, &include.content);
        hasher.update(b"\0agentic-ink-include\0");
        hasher.update(include.path.as_bytes());
        hasher.update(b"\0");
        hasher.update(&length.to_le_bytes());
        hash_normalized_ink(&mut hasher, &include.content);
    }
    format!("blake3:{}", hasher.finalize().to_hex())
}

/// Find the main Ink file in a story directory
fn find_story_ink(story_dir: &Path) -> Result<PathBuf, String> {
    let dir_name = story_dir
        .file_name()
        .ok_or_else(|| "Invalid directory".to_string())?
        .to_string_lossy();

    // `<folder>.ink`, then `main.ink`, then `story.ink`. The main file must be
    // a real file in this folder: a story folder can come from an unpacked
    // archive, and an archive can carry a link to any file on the machine. A
    // link under one of these names is refused, never followed (its text
    // would be compiled and shown as story prose).
    for name in [format!("{}.ink", dir_name), "main.ink".to_string(), "story.ink".to_string()] {
        let candidate = story_dir.join(&name);
        match crate::fs::entry_kind(&candidate) {
            crate::fs::EntryKind::File => return Ok(candidate),
            crate::fs::EntryKind::Link => {
                return Err(crate::fs::linked_file_error(&name, "story"));
            }
            _ => {}
        }
    }

    Err(format!(
        "No Ink file found in {}. Expected {}.ink, main.ink, or story.ink",
        story_dir.display(),
        dir_name
    ))
}

/// Default `https://` for stored LLM URLs that omit a scheme.
///
/// Why: Ink's pre-parser strips `//` to end-of-line wherever it appears,
/// even inside string literals, so authors cannot write `"https://..."`
/// in `VAR _llm_url`. Stories store the bare host+path (e.g.
/// `huggingface.co/.../model.gguf`) and we re-attach `https://` here.
fn normalize_llm_url(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{}", trimmed.trim_start_matches('/'))
    }
}

fn parse_schema_version(value: &str) -> Option<(u32, u32)> {
    let trimmed = value.trim();
    let (major, minor) = trimmed.split_once('.')?;
    if major.is_empty() || minor.is_empty() || minor.contains('.') {
        return None;
    }
    Some((major.parse().ok()?, minor.parse().ok()?))
}

fn compare_schema_versions(a: &str, b: &str) -> Option<std::cmp::Ordering> {
    Some(parse_schema_version(a)?.cmp(&parse_schema_version(b)?))
}

pub fn resolve_agentic_ink_schema(requested: Option<&str>) -> ScriptSchemaCompatibility {
    let minimum_supported = MIN_SUPPORTED_AGENTIC_INK_SCHEMA.to_string();
    let maximum_supported = MAX_SUPPORTED_AGENTIC_INK_SCHEMA.to_string();

    let Some(raw_requested) = requested.map(str::trim).filter(|s| !s.is_empty()) else {
        return ScriptSchemaCompatibility {
            status: ScriptSchemaStatus::AssumedSupported,
            requested: None,
            effective: Some(MAX_SUPPORTED_AGENTIC_INK_SCHEMA.to_string()),
            minimum_supported,
            maximum_supported,
            message: format!(
                "No Agentic Ink schema declared; assuming {MAX_SUPPORTED_AGENTIC_INK_SCHEMA}."
            ),
            detail: Some(format!(
                "Add VAR _agentic_ink_schema = \"{MAX_SUPPORTED_AGENTIC_INK_SCHEMA}\" to the story metadata."
            )),
        };
    };

    if parse_schema_version(raw_requested).is_none() {
        return ScriptSchemaCompatibility {
            status: ScriptSchemaStatus::Invalid,
            requested: Some(raw_requested.to_string()),
            effective: None,
            minimum_supported,
            maximum_supported,
            message: format!("Invalid Agentic Ink schema: {raw_requested}."),
            detail: Some("Use a major.minor version such as 2.0.".to_string()),
        };
    }

    if matches!(
        compare_schema_versions(raw_requested, MIN_SUPPORTED_AGENTIC_INK_SCHEMA),
        Some(std::cmp::Ordering::Less)
    ) {
        return ScriptSchemaCompatibility {
            status: ScriptSchemaStatus::TooOld,
            requested: Some(raw_requested.to_string()),
            effective: None,
            minimum_supported,
            maximum_supported,
            message: format!(
                "This story targets Agentic Ink schema {raw_requested}, which is older than this app supports."
            ),
            detail: Some(format!(
                "Minimum supported schema is Agentic Ink {MIN_SUPPORTED_AGENTIC_INK_SCHEMA}."
            )),
        };
    }

    if matches!(
        compare_schema_versions(raw_requested, MAX_SUPPORTED_AGENTIC_INK_SCHEMA),
        Some(std::cmp::Ordering::Greater)
    ) {
        // A newer schema than the engine supports is the ONE hard block in the
        // lint policy (everything else warns and plays): the story may use
        // tags/syntax this engine has never heard of, and "runs wrong" is
        // worse than "asks for an update".
        return ScriptSchemaCompatibility {
            status: ScriptSchemaStatus::Future,
            requested: Some(raw_requested.to_string()),
            effective: None,
            minimum_supported,
            maximum_supported,
            message: format!(
                "This story requires a newer version of Agentic Story (Agentic Ink {raw_requested}). Update the app to play it."
            ),
            detail: Some(format!(
                "This app supports up to Agentic Ink {MAX_SUPPORTED_AGENTIC_INK_SCHEMA}."
            )),
        };
    }

    ScriptSchemaCompatibility {
        status: ScriptSchemaStatus::Supported,
        requested: Some(raw_requested.to_string()),
        effective: Some(raw_requested.to_string()),
        minimum_supported,
        maximum_supported,
        message: format!("Agentic Ink schema {raw_requested} is supported."),
        detail: None,
    }
}

/// Extract metadata from Ink content by parsing VAR _name = "value" patterns
///
/// The set of keys matched below MUST equal the frontend registry's
/// `STORY_METADATA_VARS` (`src/lib/inkTagRegistry.ts`, minus the leading
/// `_`) — `src/lib/inkNamespace.test.ts` parses this match and fails
/// the build on drift. Add a key in both places, never one.
fn extract_metadata(ink_content: &str) -> StoryMetadata {
    let mut metadata = StoryMetadata::default();

    // Regex pattern for VAR _name = "value" or a bare value
    // This handles: VAR _title = "My Title", VAR _secret_cast = true,
    // VAR _estimated_minutes = 45
    let var_pattern =
        regex::Regex::new(r#"VAR\s+_(\w+)\s*=\s*(?:"([^"]*)"|([A-Za-z0-9_.\-]+))"#).ok();

    if let Some(re) = var_pattern {
        for caps in re.captures_iter(ink_content) {
            let key = caps.get(1).map(|m| m.as_str()).unwrap_or("");
            let value = caps
                .get(2)
                .or_else(|| caps.get(3))
                .map(|m| m.as_str())
                .unwrap_or("");

            match key {
                "title" => metadata.title = Some(value.to_string()),
                "description" => metadata.description = Some(value.to_string()),
                "author" => metadata.author = Some(value.to_string()),
                "version" => metadata.version = Some(value.to_string()),
                "agentic_ink_schema" => metadata.agentic_ink_schema = Some(value.to_string()),
                "tags" => {
                    metadata.tags = value
                        .split(',')
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect();
                }
                "estimated_minutes" => {
                    metadata.estimated_minutes = value.parse().ok();
                }
                "compatible_characters" => {
                    metadata.compatible_characters = value
                        .split(',')
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect();
                }
                "content_warnings" => {
                    metadata.content_warnings = value
                        .split(',')
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect();
                }
                "direction" => metadata.direction = Some(value.to_string()),
                "game_engine" => metadata.game_engine = Some(value.to_string()),
                "llm_url" => metadata.llm_url = Some(normalize_llm_url(value)),
                "llm_sha256" => metadata.llm_sha256 = Some(value.to_string()),
                "secret_cast" => metadata.secret_cast = value.eq_ignore_ascii_case("true"),
                "memory_scope" => metadata.memory_scope = Some(value.to_string()),
                "memory_outcome" => metadata.memory_outcome = Some(value.to_string()),
                _ => {} // Ignore unknown metadata
            }
        }
    }

    metadata.schema_compatibility =
        resolve_agentic_ink_schema(metadata.agentic_ink_schema.as_deref());

    metadata
}

/// Discover the story's media: every image/audio/video file anywhere under the
/// story folder (2026-10-11 — folder names inside a story are the author's own
/// organization; `media/` is a convention, not a requirement). Excluded: the
/// story-owned cast under `characters/` (character media, indexed from its own
/// root only when that character is loaded), the reserved root
/// `thumbnail.<ext>` (launcher art), any `memories/` folder (the app's play
/// data: a media file put there is refused), hidden directories, and
/// non-media files (`.ink`, `.txt` sidecars, caches, stores).
///
/// Routes through the shared [`crate::fs::walk_files`] walker — the same one
/// CLIP indexing, VLM analysis, and character discovery use — then classifies
/// each file by extension. Images use the shared [`crate::fs::is_image`] filter
/// so coverage matches the rest of the pipeline.
fn discover_media(story_dir: &Path) -> Result<Vec<StoryMedia>, String> {
    let mut media = Vec::new();

    for file in crate::fs::walk_files(story_dir) {
        if crate::fs::is_story_cast_path(&file.relative) || crate::fs::is_root_thumbnail(&file.relative) {
            continue;
        }
        // `memories/` is where the app keeps play data. A media file put
        // there is not story media (`story_files::media_in_memories` reports it).
        if crate::fs::is_memories_path(&file.relative) {
            continue;
        }
        // Skip hidden directories (.thumbs/ etc.). The character-side reserved
        // names (lora/, voice/, embeddings/) are NOT excluded here — a story's
        // voice/ folder is legitimate audio content.
        let hidden_dir = {
            let mut components = file.relative.split('/').collect::<Vec<_>>();
            components.pop(); // filename — dotfile names are handled by classify_media
            components.iter().any(|c| c.starts_with('.'))
        };
        if hidden_dir {
            continue;
        }
        let Some(media_type) = classify_media(&file.path) else {
            continue;
        };
        let path = file.path;
        let filename = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        // Locate the matching .txt description file (`photo.jpg.txt` wins
        // over `photo.txt` — see `format::sidecar_read_path`). A stat, not a
        // read: the text is fetched lazily by `read_media_descriptions`.
        let description_path = crate::analysis::format::sidecar_read_path(&path)
            .map(|p| p.display().to_string());

        media.push(StoryMedia {
            filename,
            path: path.display().to_string(),
            description_path,
            media_type,
        });
    }

    Ok(media)
}

/// Classify a file into image/audio/video, or `None` for non-media (including
/// description sidecars and dotfile junk like `.DS_Store` / AppleDouble files).
fn classify_media(path: &Path) -> Option<MediaType> {
    if crate::fs::is_image(path) {
        return Some(MediaType::Image);
    }
    // Dotfiles aren't content; `is_image` already excluded image-named ones.
    let hidden = path
        .file_name()
        .map(|n| n.to_string_lossy().starts_with('.'))
        .unwrap_or(true);
    if hidden {
        return None;
    }
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    if crate::fs::walk::AUDIO_EXTENSIONS.contains(&ext.as_str()) {
        Some(MediaType::Audio)
    } else if crate::fs::walk::VIDEO_EXTENSIONS.contains(&ext.as_str()) {
        Some(MediaType::Video)
    } else {
        None
    }
}

/// Scan a directory for all valid stories
pub fn scan_stories(stories_dir: &Path) -> Result<Vec<StoryIndexEntry>, String> {
    if !stories_dir.exists() {
        return Ok(vec![]);
    }

    let entries = std::fs::read_dir(stories_dir)
        .map_err(|e| format!("Failed to read stories directory: {}", e))?;

    let mut stories = Vec::new();

    for entry in entries.flatten() {
        let path = entry.path();

        // Skip non-directories and hidden folders
        if !path.is_dir() {
            continue;
        }

        let name = path.file_name().map(|n| n.to_string_lossy().to_string());
        if name.as_ref().map(|n| n.starts_with('.')).unwrap_or(true) {
            continue;
        }

        // Try to load the story
        match load_story(&path) {
            Ok(story) => {
                stories.push(StoryIndexEntry {
                    id: story.id,
                    title: story
                        .metadata
                        .title
                        .unwrap_or_else(|| "Untitled".to_string()),
                    description: story.metadata.description,
                    path: story.path,
                    agentic_ink_schema: story.metadata.agentic_ink_schema,
                    schema_compatibility: story.metadata.schema_compatibility,
                    tags: story.metadata.tags,
                    compatible_characters: story.metadata.compatible_characters,
                    estimated_minutes: story.metadata.estimated_minutes,
                    content_warnings: story.metadata.content_warnings,
                    secret_cast: story.metadata.secret_cast,
                    media_count: story.media.len(),
                    thumbnail: crate::fs::find_root_thumbnail(&path)
                        .map(|p| p.display().to_string()),
                    error: None,
                });
            }
            Err(e) => {
                // A broken story must not silently vanish from the launcher:
                // return a minimal entry carrying the error so the UI can show
                // a disabled "broken" card.
                log::warn!("Broken story at {}: {}", path.display(), e);
                let id = name.clone().unwrap_or_else(|| "unknown".to_string());
                stories.push(StoryIndexEntry {
                    id: id.clone(),
                    title: id,
                    description: None,
                    path: path.display().to_string(),
                    agentic_ink_schema: None,
                    schema_compatibility: ScriptSchemaCompatibility::default(),
                    tags: Vec::new(),
                    compatible_characters: Vec::new(),
                    estimated_minutes: None,
                    content_warnings: Vec::new(),
                    secret_cast: false,
                    media_count: 0,
                    thumbnail: None,
                    error: Some(e),
                });
            }
        }
    }

    Ok(stories)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;

    #[test]
    fn test_extract_metadata() {
        let ink = r#"
VAR _title = "Murder at Blackwood Manor"
VAR _description = "A mystery story"
VAR _author = "Test Author"
VAR _tags = "mystery, gothic, investigation"
VAR _agentic_ink_schema = "2.0"
VAR _estimated_minutes = "45"
VAR _compatible_characters = "detective, journalist"
VAR _content_warnings = "mild_horror, darkness"
VAR _llm_url = "huggingface.co/example/model/resolve/main/model.gguf"
VAR _llm_sha256 = "abc123"

-> start
"#;

        let metadata = extract_metadata(ink);

        assert_eq!(
            metadata.title,
            Some("Murder at Blackwood Manor".to_string())
        );
        assert_eq!(metadata.description, Some("A mystery story".to_string()));
        assert_eq!(metadata.author, Some("Test Author".to_string()));
        assert_eq!(metadata.agentic_ink_schema, Some("2.0".to_string()));
        assert_eq!(
            metadata.schema_compatibility.status,
            ScriptSchemaStatus::Supported
        );
        assert_eq!(metadata.tags, vec!["mystery", "gothic", "investigation"]);
        assert_eq!(metadata.estimated_minutes, Some(45));
        assert_eq!(
            metadata.compatible_characters,
            vec!["detective", "journalist"]
        );
        assert_eq!(metadata.content_warnings, vec!["mild_horror", "darkness"]);
        assert_eq!(
            metadata.llm_url,
            Some("https://huggingface.co/example/model/resolve/main/model.gguf".to_string())
        );
        assert_eq!(metadata.llm_sha256, Some("abc123".to_string()));
        assert!(!metadata.secret_cast, "absent _secret_cast = open cast");
    }

    #[test]
    fn extract_metadata_reads_bare_and_quoted_values() {
        let bare = extract_metadata("VAR _secret_cast = true\nVAR _estimated_minutes = 45\n");
        assert!(bare.secret_cast);
        assert_eq!(bare.estimated_minutes, Some(45));

        let quoted = extract_metadata("VAR _secret_cast = \"TRUE\"\n");
        assert!(quoted.secret_cast);

        let off = extract_metadata("VAR _secret_cast = false\n");
        assert!(!off.secret_cast);
    }

    #[test]
    fn extract_metadata_reads_memory_keys() {
        // The two keys the engine-side parser had and this one lacked
        // (2026-10-11 drift fix — both now read STORY_METADATA_VARS).
        let m = extract_metadata(
            "VAR _memory_scope = \"horizon\"\nVAR _memory_outcome = \"story_only\"\n",
        );
        assert_eq!(m.memory_scope.as_deref(), Some("horizon"));
        assert_eq!(m.memory_outcome.as_deref(), Some("story_only"));
        let none = extract_metadata("VAR _title = \"T\"\n");
        assert!(none.memory_scope.is_none() && none.memory_outcome.is_none());
    }

    #[test]
    fn resolves_future_agentic_ink_schema_as_blocked() {
        let compatibility = resolve_agentic_ink_schema(Some("2.1"));

        assert_eq!(compatibility.status, ScriptSchemaStatus::Future);
        assert_eq!(compatibility.requested, Some("2.1".to_string()));
        assert_eq!(compatibility.effective, None);
        assert!(compatibility.message.contains("newer version"));
    }

    #[test]
    fn schema_2_fixture_and_1x_fixtures_load_as_supported() {
        // Conformance: the 2.0 fixture loads as 2.0, and every other
        // conformance fixture (frozen at its 1.x beta header) still loads.
        let stories = Path::new(env!("CARGO_MANIFEST_DIR")).join("../stories");
        let two = load_story(&stories.join("conformance_schema_2_test")).unwrap();
        assert_eq!(
            two.metadata.schema_compatibility.status,
            ScriptSchemaStatus::Supported
        );
        assert_eq!(two.metadata.agentic_ink_schema.as_deref(), Some("2.0"));

        let mut seen = 0;
        for entry in std::fs::read_dir(&stories).unwrap() {
            let dir = entry.unwrap().path();
            let name = dir.file_name().unwrap().to_string_lossy().to_string();
            if !name.starts_with("conformance_") || !dir.is_dir() {
                continue;
            }
            let story = load_story(&dir).unwrap();
            assert_eq!(
                story.metadata.schema_compatibility.status,
                ScriptSchemaStatus::Supported,
                "{name}"
            );
            seen += 1;
        }
        assert!(seen > 30, "expected the conformance suite, saw {seen}");
    }

    #[test]
    fn resolves_2_0_and_the_1x_beta_headers_as_supported() {
        // 2.0 is the first public baseline; every 1.x header is its beta and
        // keeps loading (the frozen conformance fixtures declare 1.x).
        for v in ["2.0", "1.0", "1.9", "1.17"] {
            let compatibility = resolve_agentic_ink_schema(Some(v));
            assert_eq!(compatibility.status, ScriptSchemaStatus::Supported, "{v}");
            assert_eq!(compatibility.effective.as_deref(), Some(v));
        }
        let missing = resolve_agentic_ink_schema(None);
        assert_eq!(missing.status, ScriptSchemaStatus::AssumedSupported);
        assert_eq!(missing.effective.as_deref(), Some("2.0"));
        assert!(missing.message.contains("assuming 2.0"));
    }

    #[test]
    fn resolves_old_agentic_ink_schema_as_blocked() {
        let compatibility = resolve_agentic_ink_schema(Some("0.9"));

        assert_eq!(compatibility.status, ScriptSchemaStatus::TooOld);
        assert_eq!(compatibility.requested, Some("0.9".to_string()));
        assert_eq!(compatibility.effective, None);
        assert!(compatibility
            .message
            .contains("older than this app supports"));
    }

    #[test]
    fn resolves_invalid_agentic_ink_schema_as_blocked() {
        let compatibility = resolve_agentic_ink_schema(Some("banana"));

        assert_eq!(compatibility.status, ScriptSchemaStatus::Invalid);
        assert_eq!(compatibility.effective, None);
    }

    #[test]
    fn normalize_llm_url_prepends_https_when_missing() {
        assert_eq!(
            normalize_llm_url("huggingface.co/org/repo/resolve/main/model.gguf"),
            "https://huggingface.co/org/repo/resolve/main/model.gguf"
        );
        assert_eq!(
            normalize_llm_url("/huggingface.co/org/repo/resolve/main/model.gguf"),
            "https://huggingface.co/org/repo/resolve/main/model.gguf"
        );
        assert_eq!(
            normalize_llm_url("  huggingface.co/x.gguf  "),
            "https://huggingface.co/x.gguf"
        );
    }

    #[test]
    fn normalize_llm_url_preserves_existing_scheme() {
        assert_eq!(
            normalize_llm_url("https://huggingface.co/x.gguf"),
            "https://huggingface.co/x.gguf"
        );
        // http:// is left as-is so unsafe_download_reason can flag it.
        assert_eq!(
            normalize_llm_url("http://huggingface.co/x.gguf"),
            "http://huggingface.co/x.gguf"
        );
    }

    #[test]
    fn test_load_story() {
        let dir = tempdir().unwrap();
        let story_dir = dir.path().join("murder");
        std::fs::create_dir(&story_dir).unwrap();

        // Create Ink file
        let ink = r#"
VAR _title = "Murder Mystery"
VAR _agentic_ink_schema = "2.0"
VAR _tags = "mystery"

-> start

=== start ===
You enter the manor.
-> END
"#;
        let ink_path = story_dir.join("murder.ink");
        let mut file = std::fs::File::create(&ink_path).unwrap();
        file.write_all(ink.as_bytes()).unwrap();

        // Create media folder
        let media_dir = story_dir.join("media");
        std::fs::create_dir(&media_dir).unwrap();

        // Create a media file
        let img_path = media_dir.join("clue.png");
        std::fs::File::create(&img_path).unwrap();

        // Load story
        let story = load_story(&story_dir).unwrap();

        assert_eq!(story.id, "murder");
        assert_eq!(story.metadata.title, Some("Murder Mystery".to_string()));
        assert_eq!(story.metadata.agentic_ink_schema, Some("2.0".to_string()));
        assert_eq!(story.metadata.tags, vec!["mystery"]);
        assert_eq!(story.media.len(), 1);
        assert_eq!(story.media[0].filename, "clue.png");
        assert_eq!(story.media[0].media_type, MediaType::Image);
        assert_eq!(story.content_hash, story_content_hash(ink));
    }

    #[test]
    fn story_media_is_the_whole_story_folder_minus_cast_thumbnail_and_hidden() {
        let dir = tempdir().unwrap();
        let story_dir = dir.path().join("demo");
        for sub in [
            "media/evidence",
            "evidence",
            "props/characters",
            "characters/bob/outfit/01",
            ".thumbs",
            "sounds",
            "memories",
            "media/memories",
        ] {
            std::fs::create_dir_all(story_dir.join(sub)).unwrap();
        }
        let touch = |rel: &str| std::fs::write(story_dir.join(rel), b"x").unwrap();
        touch("demo.ink");
        // Story media: anywhere under the story root, any folder name.
        touch("root_scene.png");
        touch("media/evidence/letter.png");
        touch("evidence/letter.png");
        touch("props/characters/statue.jpg"); // a deeper "characters" is the author's own
        touch("sounds/door.ogg");
        touch("intro.mp4");
        // Not story media.
        touch("characters/bob/front.png"); // story-owned cast → character media
        touch("characters/bob/outfit/01/a.png");
        touch("thumbnail.png"); // launcher art
        touch(".thumbs/cache.png"); // hidden dir
        touch("root_scene.txt"); // sidecar
        touch("memories/stats.yaml"); // play data
        touch("memories/story.mv2");
        touch("memories/flashback.png"); // dropped into the app's folder: refused
        touch("media/memories/flashback.png"); // any folder named memories
        touch("stats.yaml"); // left by an earlier layout
        touch("image_vectors.bin");

        let story = load_story(&story_dir).unwrap();
        let mut rels: Vec<String> = story
            .media
            .iter()
            .map(|m| {
                crate::fs::relative_normalized(Path::new(&m.path), &story_dir).unwrap()
            })
            .collect();
        rels.sort();
        assert_eq!(
            rels,
            vec![
                "evidence/letter.png",
                "intro.mp4",
                "media/evidence/letter.png",
                "props/characters/statue.jpg",
                "root_scene.png",
                "sounds/door.ogg",
            ]
        );
        let scene = story.media.iter().find(|m| m.filename == "root_scene.png").unwrap();
        assert!(scene.description_path.is_some(), "sidecar located beside a root-level image");
        let door = story.media.iter().find(|m| m.filename == "door.ogg").unwrap();
        assert_eq!(door.media_type, MediaType::Audio);
    }

    #[test]
    fn story_content_hash_is_stable_and_ignores_line_endings() {
        let lf = "VAR _version = \"1\"\n-> start\n=== start ===\nHi.\n-> END\n";
        let hash = story_content_hash(lf);
        // Pinned: the hash is recorded in save files, so its algorithm is part
        // of the save format. A change here makes every existing save read as
        // "story changed" — don't.
        assert_eq!(
            hash,
            format!("blake3:{}", blake3::hash(lf.as_bytes()).to_hex())
        );
        assert!(hash.starts_with("blake3:") && hash.len() == "blake3:".len() + 64);
        // CRLF checkout and a BOM are not edits.
        assert_eq!(story_content_hash(&lf.replace('\n', "\r\n")), hash);
        assert_eq!(story_content_hash(&format!("\u{feff}{lf}")), hash);
        // A real edit is.
        assert_ne!(story_content_hash(&lf.replace("Hi.", "Hello.")), hash);
        // A lone CR is content, not a line ending we normalize.
        assert_ne!(story_content_hash(&lf.replace('\n', "\r")), hash);
    }

    #[test]
    fn test_find_story_ink() {
        let dir = tempdir().unwrap();
        let story_dir = dir.path().join("adventure");
        std::fs::create_dir(&story_dir).unwrap();

        // Test with main.ink
        let ink_path = story_dir.join("main.ink");
        std::fs::File::create(&ink_path).unwrap();

        let found = find_story_ink(&story_dir).unwrap();
        assert_eq!(found, ink_path);
    }

    /// A story folder can come from an unpacked archive, and an archive can
    /// carry a link to any file on the machine. A linked main file is refused
    /// by name and the story still appears in the launcher, with that error.
    #[cfg(unix)]
    #[test]
    fn a_linked_main_ink_file_is_refused_not_followed() {
        let dir = tempdir().unwrap();
        let outside = dir.path().join("outside.txt");
        std::fs::write(&outside, "SECRET text from another file\n").unwrap();
        let stories = dir.path().join("stories");
        std::fs::create_dir(&stories).unwrap();

        for file_name in ["heist.ink", "main.ink", "story.ink"] {
            let story_dir = stories.join("heist");
            let _ = std::fs::remove_dir_all(&story_dir);
            std::fs::create_dir(&story_dir).unwrap();
            std::os::unix::fs::symlink(&outside, story_dir.join(file_name)).unwrap();

            let err = find_story_ink(&story_dir).unwrap_err();
            assert_eq!(
                err,
                format!("{file_name} is a symbolic link. Copy the file into the story folder.")
            );
            assert!(load_story(&story_dir).is_err());

            let entries = scan_stories(&stories).unwrap();
            let entry = entries.iter().find(|e| e.id == "heist").unwrap();
            let shown = entry.error.as_deref().unwrap();
            assert!(shown.contains("symbolic link"), "got: {shown}");
            assert!(!shown.contains("outside") && !shown.contains("SECRET"), "got: {shown}");
        }

        // A link under an earlier name is not skipped in favour of a real
        // file under a later one.
        let story_dir = stories.join("heist");
        std::fs::remove_dir_all(&story_dir).unwrap();
        std::fs::create_dir(&story_dir).unwrap();
        std::fs::write(story_dir.join("story.ink"), "-> END\n").unwrap();
        std::os::unix::fs::symlink(&outside, story_dir.join("main.ink")).unwrap();
        assert!(find_story_ink(&story_dir).unwrap_err().contains("main.ink is a symbolic link"));
        assert_eq!(
            std::fs::read_to_string(&outside).unwrap(),
            "SECRET text from another file\n",
            "the link target is never written"
        );

        // A story FOLDER that is itself a link is the user's own setup and loads.
        let real = dir.path().join("real_story");
        std::fs::create_dir(&real).unwrap();
        std::fs::write(real.join("linked_story.ink"), "-> END\n").unwrap();
        std::os::unix::fs::symlink(&real, stories.join("linked_story")).unwrap();
        assert!(find_story_ink(&stories.join("linked_story")).is_ok());
    }

    #[test]
    fn scan_returns_broken_stories_with_error_instead_of_skipping() {
        let dir = tempdir().unwrap();

        // One valid story.
        let good = dir.path().join("good_story");
        std::fs::create_dir(&good).unwrap();
        let mut file = std::fs::File::create(good.join("good_story.ink")).unwrap();
        file.write_all(b"VAR _title = \"Good\"\n-> start\n=== start ===\nHi.\n-> END\n")
            .unwrap();

        // One broken story: a directory with no .ink file at all.
        let broken = dir.path().join("broken_story");
        std::fs::create_dir(&broken).unwrap();
        std::fs::File::create(broken.join("notes.txt")).unwrap();

        let entries = scan_stories(dir.path()).unwrap();
        assert_eq!(entries.len(), 2, "broken story must still appear in the index");

        let good_entry = entries.iter().find(|e| e.id == "good_story").unwrap();
        assert!(good_entry.error.is_none());

        let broken_entry = entries.iter().find(|e| e.id == "broken_story").unwrap();
        let err = broken_entry.error.as_deref().expect("broken entry carries the load error");
        assert!(!err.is_empty());
        assert_eq!(broken_entry.title, "broken_story"); // falls back to dir name
    }
}
