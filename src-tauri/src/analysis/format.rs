//! Sidecar file parsing, formatting, and atomic writing.
//!
//! Supports two sidecar formats:
//! - **Description-first** (new): natural language description, blank line,
//!   optional OCR text paragraph ("The text on the sign says …") + blank line,
//!   then tags on the last paragraph
//! - **Tags-first** (legacy): comma-separated tags on first line, description below
//!
//! Auto-detects format on read, always writes description-first. On read, the
//! OCR text paragraph is folded into the description so every consumer
//! (CLIP index, media planner) sees it without an API change.

use std::path::{Path, PathBuf};

/// Detected sidecar format.
#[derive(Debug, Clone, PartialEq)]
pub enum SidecarFormat {
    /// Description-first: paragraph(s), blank line, tags
    DescriptionFirst,
    /// Tags-first: comma-separated tags on line 1, description below
    TagsFirst,
    /// Empty or unrecognized
    Unknown,
}

/// Parsed sidecar content.
#[derive(Debug, Clone, Default)]
pub struct ParsedSidecar {
    pub description: String,
    pub tags: Vec<String>,
}

/// Detect the format of a sidecar file's content.
pub fn detect_sidecar_format(content: &str) -> SidecarFormat {
    let content = content.trim();
    if content.is_empty() {
        return SidecarFormat::Unknown;
    }

    let first_line = content.lines().next().unwrap_or("");

    // Heuristic: if first line has many commas and short tokens, it's tags-first.
    // A sentence ending in a period is never a tag line, however comma-dense:
    // the VLM's opening sentence is a short comma-separated list of facts
    // ("A close-up of a woman facing right, eyes closed, smiling, kneeling.").
    let commas = first_line.matches(',').count();
    let words = first_line.split_whitespace().count();
    let sentence = first_line.contains('.');

    if commas >= 3 && words <= commas * 3 && !sentence {
        // Looks like comma-separated tags
        SidecarFormat::TagsFirst
    } else if first_line.len() > 30 || sentence {
        // Looks like a sentence (description-first)
        SidecarFormat::DescriptionFirst
    } else if commas >= 1 && words <= 5 {
        SidecarFormat::TagsFirst
    } else {
        SidecarFormat::DescriptionFirst
    }
}

/// Parse sidecar content, auto-detecting format.
pub fn parse_sidecar(content: &str) -> ParsedSidecar {
    let content = content.trim();
    if content.is_empty() {
        return ParsedSidecar::default();
    }

    match detect_sidecar_format(content) {
        SidecarFormat::DescriptionFirst => parse_description_first(content),
        SidecarFormat::TagsFirst => parse_tags_first(content),
        SidecarFormat::Unknown => ParsedSidecar::default(),
    }
}

/// Parse description-first format:
/// ```text
/// A young woman jogging through a park.
/// She wears athletic clothing.
///
/// The text on her shirt says "TOKYO".
///
/// 1girl, jogging, park, athletic, outdoors
/// ```
fn parse_description_first(content: &str) -> ParsedSidecar {
    // The last paragraph is the tag line; any middle paragraphs (the OCR
    // text section) stay with the description so every consumer sees them.
    let paragraphs: Vec<&str> = content
        .split("\n\n")
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .collect();

    match paragraphs.split_last() {
        Some((tag_line, rest)) if !rest.is_empty() => ParsedSidecar {
            description: rest.join("\n\n"),
            tags: parse_tag_line(tag_line),
        },
        _ => ParsedSidecar {
            description: content.trim().to_string(),
            tags: Vec::new(),
        },
    }
}

/// Parse tags-first format (legacy):
/// ```text
/// 1girl, jogging, park, athletic, outdoors
/// A young woman jogging through a park.
/// ```
fn parse_tags_first(content: &str) -> ParsedSidecar {
    let lines: Vec<&str> = content.lines().collect();
    if lines.is_empty() {
        return ParsedSidecar::default();
    }

    let tags = parse_tag_line(lines[0]);
    let description = lines[1..].join("\n").trim().to_string();

    ParsedSidecar { description, tags }
}

/// Parse a comma-separated tag line into individual tags.
/// Most tags a VLM answer may contribute to a sidecar (the prompt asks for
/// 15-25; the request grammar bounds it at 25 too).
pub const MAX_VLM_TAGS: usize = 25;

/// Backstop for a VLM tag list that slipped past the request grammar (a
/// custom prompt, or a server that ignored it): drop repeats, case-folded,
/// keeping first occurrence order, and keep at most [`MAX_VLM_TAGS`]. A
/// repetition loop ("sibling focus, sibling attention, …" × 50) can then
/// never reach a sidecar.
fn tidy_vlm_tags(tags: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    tags.into_iter()
        .filter(|t| seen.insert(t.to_lowercase()))
        .take(MAX_VLM_TAGS)
        .collect()
}

fn parse_tag_line(line: &str) -> Vec<String> {
    line.split(',')
        .map(|t| t.trim().to_lowercase())
        .filter(|t| !t.is_empty())
        .collect()
}

/// Find a section marker at the start of a line (case-insensitive input).
/// Returns (marker position, content start). Line-anchored so a word like
/// "context:" inside prose can't be mistaken for the TEXT: heading.
fn find_line_marker(lower: &str, marker: &str) -> Option<(usize, usize)> {
    let mut offset = 0;
    for line in lower.split('\n') {
        let trimmed = line.trim_start();
        if trimmed.starts_with(marker) {
            let pos = offset + (line.len() - trimmed.len());
            return Some((pos, pos + marker.len()));
        }
        offset += line.len() + 1;
    }
    None
}

/// The prompt forbids a TEXT section for textless images, but a model may
/// still emit one saying "None" — that must not reach the sidecar. Nor may a
/// parroted copy of the prompt's own format examples: small models copy them
/// verbatim when they see a text-bearing surface they can't actually read
/// (observed live on a blurry TV), so any line containing a sentinel from
/// `vlm::TEXT_EXAMPLE_SENTINELS` is dropped wholesale.
fn clean_text_section(text: &str) -> Option<String> {
    let kept: Vec<&str> = text
        .lines()
        .filter(|line| {
            let upper = line.to_uppercase();
            !super::vlm::TEXT_EXAMPLE_SENTINELS
                .iter()
                .any(|sentinel| upper.contains(sentinel))
        })
        .collect();
    let joined = kept.join("\n");
    let t = joined.trim();
    let lower = t.to_lowercase();
    if t.is_empty()
        || lower == "n/a"
        || lower.starts_with("none")
        || lower.starts_with("no text")
        || lower.starts_with("no readable")
        || lower.starts_with("there is no")
    {
        return None;
    }
    Some(t.to_string())
}

/// Parse raw VLM output into (description, tags, ocr text).
///
/// Expects output with DESCRIPTION: and TAGS: sections, plus an optional
/// TEXT: section (prompted between them, but accepted anywhere).
/// Falls back to treating the whole output as description if sections not found.
///
/// Hardened against two observed VLM misbehaviors despite prompt instructions:
/// markdown emphasis (`**DESCRIPTION:**`, `**` separators) is stripped, and
/// anything after the tag paragraph — e.g. the model echoing the file-metadata
/// hints back as its own trailing section — is cut off.
pub fn parse_vlm_output(raw: &str) -> (String, Vec<String>, Option<String>) {
    // Asterisks only ever appear as markdown emphasis — never in prose or
    // booru tags — so stripping them globally is safe and un-bolds headings.
    let raw = raw.replace('*', "");
    let raw = raw.trim();
    let lower = raw.to_lowercase();

    // Try to find DESCRIPTION: and TAGS: sections
    let desc_start = lower.find("description:").map(|i| i + "description:".len());
    let tags_idx = lower.find("tags:");
    let text_marker = find_line_marker(&lower, "text:");

    // A DESCRIPTION marker alone is enough to parse by sections — a long TEXT
    // transcription can push TAGS past max_tokens, and that clipped output
    // must still yield a clean description + text rather than fallback junk.
    if let Some(desc_start) = desc_start {
        let text_pos = text_marker.map(|(pos, _)| pos);

        let mut desc_end = raw.len();
        if let Some(t) = tags_idx {
            if t >= desc_start {
                desc_end = desc_end.min(t);
            }
        }
        if let Some(x) = text_pos {
            if x >= desc_start {
                desc_end = desc_end.min(x);
            }
        }
        let description = raw[desc_start..desc_end].trim().to_string();

        // Tags are one comma-separated paragraph, bounded by a following TEXT
        // section if the model put it there. Stop at the first blank line or
        // heading-like line (contains a colon) — anything past that is the
        // model rambling, not tags.
        let tags = match tags_idx {
            Some(tags_idx) => {
                let tags_content = tags_idx + "tags:".len();
                let mut tags_end = raw.len();
                if let Some(x) = text_pos {
                    if x > tags_content {
                        tags_end = x;
                    }
                }
                let tags_text = raw[tags_content..tags_end]
                    .split("\n\n")
                    .next()
                    .unwrap_or("")
                    .lines()
                    .take_while(|line| !line.contains(':'))
                    .collect::<Vec<_>>()
                    .join(" ");
                parse_tag_line(&tags_text)
            }
            None => Vec::new(),
        };

        let text = text_marker.and_then(|(text_pos, content_start)| {
            let end = match tags_idx {
                Some(t) if t > text_pos => t,
                _ => raw.len(),
            };
            clean_text_section(&raw[content_start..end])
        });

        return (description, tidy_vlm_tags(tags), text);
    }

    // Fallback: if there's a blank line, split there
    if let Some(blank_idx) = raw.find("\n\n") {
        let description = raw[..blank_idx].trim().to_string();
        let tags = parse_tag_line(&raw[blank_idx + 2..]);
        if !tags.is_empty() {
            return (description, tidy_vlm_tags(tags), None);
        }
    }

    // Final fallback: whole output is description, no tags
    (raw.to_string(), Vec::new(), None)
}

/// Format description, optional OCR text, and tags into the description-first
/// sidecar format: description, then the text paragraph, then the tag line,
/// separated by blank lines.
pub fn format_sidecar(description: &str, text: Option<&str>, tags: &[String]) -> String {
    let mut output = description.trim().to_string();
    if let Some(text) = text {
        let text = text.trim();
        if !text.is_empty() {
            output.push_str("\n\n");
            output.push_str(text);
        }
    }
    if !tags.is_empty() {
        output.push_str("\n\n");
        output.push_str(&tags.join(", "));
    }
    output.push('\n');
    output
}

/// The sidecar name that keeps the media file's extension: `photo.jpg.txt`.
///
/// Used only when two media files in one folder share a stem (`photo.jpg`
/// and `photo.png`) and would otherwise overwrite each other's `photo.txt`.
fn sidecar_path_full_name(media_path: &Path) -> PathBuf {
    let name = media_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    media_path.with_file_name(format!("{name}.txt"))
}

/// The plain sidecar name: `photo.txt`.
fn sidecar_path_stem(media_path: &Path) -> PathBuf {
    media_path.with_extension("txt")
}

/// Whether `candidate` is a media file (image, video or audio) other than
/// `media_path` that has the same stem — the sidecar-collision case.
fn shares_stem_with_other_media(media_path: &Path, candidate: &Path) -> bool {
    if candidate == media_path {
        return false;
    }
    let same_stem = candidate.file_stem().is_some() && candidate.file_stem() == media_path.file_stem();
    same_stem && crate::fs::is_media_file(candidate)
}

/// Where a media file's sidecar lives, if it exists.
///
/// Looks for the collision-safe name (`photo.jpg.txt`) first, then the plain
/// name (`photo.txt`), so a folder that holds `photo.jpg` + `photo.png` with
/// both naming forms resolves each image to its own description.
pub fn sidecar_read_path(media_path: &Path) -> Option<PathBuf> {
    let full = sidecar_path_full_name(media_path);
    if full.is_file() {
        return Some(full);
    }
    let stem = sidecar_path_stem(media_path);
    if stem.is_file() {
        return Some(stem);
    }
    None
}

/// Where a new sidecar for `media_path` is written.
///
/// `photo.txt` unless another media file in the same folder shares the stem
/// (`photo.jpg` + `photo.png`), in which case the extension is kept:
/// `photo.jpg.txt`. An existing sidecar under either name is reused so a
/// re-analysis never leaves two descriptions for one image.
pub fn sidecar_write_path(media_path: &Path) -> PathBuf {
    let full = sidecar_path_full_name(media_path);
    if full.is_file() {
        return full;
    }
    let collides = media_path
        .parent()
        .and_then(|dir| std::fs::read_dir(dir).ok())
        .map(|entries| {
            entries
                .flatten()
                .any(|entry| shares_stem_with_other_media(media_path, &entry.path()))
        })
        .unwrap_or(false);
    if collides {
        full
    } else {
        sidecar_path_stem(media_path)
    }
}

/// Write a sidecar file atomically (.tmp → rename) at [`sidecar_write_path`].
/// Returns the path written.
pub fn write_sidecar(media_path: &Path, content: &str) -> Result<PathBuf, String> {
    let sidecar_path = sidecar_write_path(media_path);
    let tmp_path = sidecar_path.with_extension("txt.tmp");

    std::fs::write(&tmp_path, content)
        .map_err(|e| format!("Failed to write sidecar tmp: {}", e))?;

    std::fs::rename(&tmp_path, &sidecar_path)
        .map_err(|e| format!("Failed to rename sidecar: {}", e))?;

    Ok(sidecar_path)
}

/// Check if a media file has a sidecar description.
pub fn has_sidecar(media_path: &Path) -> bool {
    sidecar_read_path(media_path).is_some()
}

/// Read and parse a sidecar file for a media file.
pub fn read_sidecar(media_path: &Path) -> Option<ParsedSidecar> {
    let sidecar_path = sidecar_read_path(media_path)?;
    let content = std::fs::read_to_string(&sidecar_path).ok()?;
    Some(parse_sidecar(&content))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_detect_description_first() {
        let content = "A young woman with long red hair jogs through a sunlit park path.\nShe wears a navy athletic outfit.\n\n1girl, red_hair, jogging, park";
        assert_eq!(
            detect_sidecar_format(content),
            SidecarFormat::DescriptionFirst
        );
    }

    #[test]
    fn test_detect_tags_first() {
        let content =
            "1girl, red_hair, jogging, park, golden_hour, full_body\nA young woman jogging.";
        assert_eq!(detect_sidecar_format(content), SidecarFormat::TagsFirst);
    }

    /// The ordered opening sentence is comma-dense but ends in a period;
    /// it must never be read as a tag line.
    #[test]
    fn test_detect_comma_dense_sentence_is_description() {
        let content = "A close-up of a woman facing right, eyes closed, smiling, kneeling.\nShe wears a white shirt.\n\nwoman, close-up, eyes closed, kneeling, white shirt";
        assert_eq!(detect_sidecar_format(content), SidecarFormat::DescriptionFirst);
        let parsed = parse_sidecar(content);
        assert!(parsed.description.starts_with("A close-up of a woman"));
        assert_eq!(parsed.tags.len(), 5);
    }

    #[test]
    fn test_detect_empty() {
        assert_eq!(detect_sidecar_format(""), SidecarFormat::Unknown);
        assert_eq!(detect_sidecar_format("  "), SidecarFormat::Unknown);
    }

    #[test]
    fn test_parse_description_first() {
        let content =
            "A rainy city street at night with neon reflections.\n\ncity, rain, night, neon, urban";
        let parsed = parse_sidecar(content);
        assert_eq!(
            parsed.description,
            "A rainy city street at night with neon reflections."
        );
        assert_eq!(parsed.tags, vec!["city", "rain", "night", "neon", "urban"]);
    }

    #[test]
    fn test_parse_tags_first_legacy() {
        let content = "city, rain, night, neon, urban\nA rainy city street at night.";
        let parsed = parse_sidecar(content);
        assert_eq!(parsed.tags, vec!["city", "rain", "night", "neon", "urban"]);
        assert_eq!(parsed.description, "A rainy city street at night.");
    }

    #[test]
    fn test_parse_description_only() {
        let content = "A beautiful sunset over the ocean with orange and purple clouds.";
        let parsed = parse_sidecar(content);
        assert_eq!(parsed.description, content);
        assert!(parsed.tags.is_empty());
    }

    #[test]
    fn test_parse_vlm_output_with_sections() {
        let raw = "DESCRIPTION:\nA woman jogging in a park during golden hour.\n\nTAGS:\n1girl, jogging, park, golden_hour, outdoors";
        let (desc, tags, text) = parse_vlm_output(raw);
        assert_eq!(desc, "A woman jogging in a park during golden hour.");
        assert!(tags.contains(&"jogging".to_string()));
        assert!(tags.contains(&"golden_hour".to_string()));
        assert_eq!(text, None);
    }

    #[test]
    fn test_parse_vlm_output_with_text_section() {
        let raw = "DESCRIPTION:\nA neon storefront at night.\n\nTEXT:\nThe text on the sign says \"OPEN 24 HOURS\". The text on the door says \"PULL\".\n\nTAGS:\nstorefront, neon, night, sign";
        let (desc, tags, text) = parse_vlm_output(raw);
        assert_eq!(desc, "A neon storefront at night.");
        assert_eq!(tags, vec!["storefront", "neon", "night", "sign"]);
        assert_eq!(
            text.as_deref(),
            Some("The text on the sign says \"OPEN 24 HOURS\". The text on the door says \"PULL\".")
        );
    }

    #[test]
    fn test_parse_vlm_output_text_after_tags_still_captured() {
        // Prompt puts TEXT between the sections, but accept a model that
        // appends it after the tag list instead.
        let raw = "DESCRIPTION:\nA storefront.\n\nTAGS:\nstorefront, sign\n\nTEXT:\nThe text on the sign says \"SALE\".";
        let (desc, tags, text) = parse_vlm_output(raw);
        assert_eq!(desc, "A storefront.");
        assert_eq!(tags, vec!["storefront", "sign"]);
        assert_eq!(text.as_deref(), Some("The text on the sign says \"SALE\"."));
    }

    #[test]
    fn test_parse_vlm_output_parroted_example_dropped() {
        // Observed live on _DSC9875.jpg: the model copied the prompt's
        // format example verbatim for a blurry TV. Sentinel-bearing lines
        // must never reach the sidecar; an all-parrot section vanishes.
        let raw = "DESCRIPTION:\nThree people at a bar.\n\nTEXT:\nThe text on the screen says \"EXAMPLE HEADING\", \"EXAMPLE BUTTON\", and \"EXAMPLE LABEL\".\n\nTAGS:\nbar, night, group";
        let (desc, tags, text) = parse_vlm_output(raw);
        assert_eq!(desc, "Three people at a bar.");
        assert_eq!(tags, vec!["bar", "night", "group"]);
        assert_eq!(text, None);
    }

    #[test]
    fn test_parse_vlm_output_parrot_line_dropped_real_line_kept() {
        let raw = "DESCRIPTION:\nA storefront.\n\nTEXT:\nThe text on the sign says \"EXAMPLE SIGN TEXT\".\nThe text on the door says \"PULL\".\n\nTAGS:\nstorefront";
        let (_, _, text) = parse_vlm_output(raw);
        assert_eq!(text.as_deref(), Some("The text on the door says \"PULL\"."));
    }

    #[test]
    fn test_parse_vlm_output_clipped_before_tags() {
        // A long transcription can hit max_tokens before TAGS is emitted.
        // The clipped output must still parse into description + text — not
        // fall back to treating marker headings as content.
        let raw = "DESCRIPTION:\nA hand holding a smartphone.\n\nTEXT:\nThe text on the screen says \"Recommend me my next favorite Turbo Grafx 16 game\". The text on the butto";
        let (desc, tags, text) = parse_vlm_output(raw);
        assert_eq!(desc, "A hand holding a smartphone.");
        assert!(tags.is_empty());
        assert_eq!(
            text.as_deref(),
            Some("The text on the screen says \"Recommend me my next favorite Turbo Grafx 16 game\". The text on the butto")
        );
    }

    #[test]
    fn test_parse_vlm_output_description_only_marker() {
        let raw = "DESCRIPTION:\nA forest clearing at dawn.";
        let (desc, tags, text) = parse_vlm_output(raw);
        assert_eq!(desc, "A forest clearing at dawn.");
        assert!(tags.is_empty());
        assert_eq!(text, None);
    }

    #[test]
    fn test_parse_vlm_output_text_absence_dropped() {
        let raw = "DESCRIPTION:\nA forest.\n\nTEXT:\nNone.\n\nTAGS:\nforest, trees";
        let (desc, tags, text) = parse_vlm_output(raw);
        assert_eq!(desc, "A forest.");
        assert_eq!(tags, vec!["forest", "trees"]);
        assert_eq!(text, None);
    }

    #[test]
    fn test_parse_vlm_output_prose_context_word_not_text_marker() {
        // "context:" inside prose must not be mistaken for the TEXT heading.
        let raw = "DESCRIPTION:\nA man reading. The setting gives context: a library.\n\nTAGS:\nman, reading, library";
        let (desc, tags, text) = parse_vlm_output(raw);
        assert_eq!(desc, "A man reading. The setting gives context: a library.");
        assert_eq!(tags, vec!["man", "reading", "library"]);
        assert_eq!(text, None);
    }

    #[test]
    fn test_parse_vlm_output_drops_trailing_metadata_echo() {
        // Observed live: the VLM echoes the file-metadata hints back as its
        // own third section after the tag list. It must not reach the sidecar.
        let raw = "DESCRIPTION:\nThree people in a bar at night.\n\nTAGS:\nthree people, bar, night, cancun, puerto morelos\n\nfile metadata:\nthe image was taken at night in puerto morelos, quintana roo, mexico.";
        let (desc, tags, text) = parse_vlm_output(raw);
        assert_eq!(text, None);
        assert_eq!(desc, "Three people in a bar at night.");
        assert_eq!(
            tags,
            vec!["three people", "bar", "night", "cancun", "puerto morelos"]
        );
    }

    #[test]
    fn test_parse_vlm_output_drops_heading_after_single_newline() {
        let raw = "DESCRIPTION:\nA cat.\n\nTAGS:\ncat, windowsill\nfile metadata: taken indoors";
        let (desc, tags, _) = parse_vlm_output(raw);
        assert_eq!(desc, "A cat.");
        assert_eq!(tags, vec!["cat", "windowsill"]);
    }

    #[test]
    fn test_parse_vlm_output_strips_markdown_asterisks() {
        // Observed live: some models bold the section markers despite the
        // plain-text instruction.
        let raw = "**DESCRIPTION:**\nA dog running on a beach.\n\n**TAGS:**\ndog, beach, running";
        let (desc, tags, _) = parse_vlm_output(raw);
        assert_eq!(desc, "A dog running on a beach.");
        assert_eq!(tags, vec!["dog", "beach", "running"]);
    }

    #[test]
    fn test_parse_vlm_output_fallback() {
        let raw = "A simple image of a cat sitting on a windowsill.";
        let (desc, tags, text) = parse_vlm_output(raw);
        assert_eq!(text, None);
        assert_eq!(desc, raw);
        assert!(tags.is_empty());
    }

    #[test]
    fn test_format_sidecar() {
        let desc = "A rainy street at night.";
        let tags = vec!["rain".to_string(), "night".to_string(), "urban".to_string()];
        let output = format_sidecar(desc, None, &tags);
        assert_eq!(output, "A rainy street at night.\n\nrain, night, urban\n");
    }

    #[test]
    fn test_format_sidecar_no_tags() {
        let desc = "A simple scene.";
        let output = format_sidecar(desc, None, &[]);
        assert_eq!(output, "A simple scene.\n");
    }

    #[test]
    fn test_format_sidecar_with_text() {
        let desc = "A neon storefront at night.";
        let tags = vec!["storefront".to_string(), "neon".to_string()];
        let output = format_sidecar(desc, Some("The text on the sign says \"OPEN\"."), &tags);
        assert_eq!(
            output,
            "A neon storefront at night.\n\nThe text on the sign says \"OPEN\".\n\nstorefront, neon\n"
        );
    }

    #[test]
    fn test_sidecar_text_paragraph_folds_into_description() {
        // Reading a three-paragraph sidecar keeps the OCR text with the
        // description and still takes the last paragraph as tags.
        let content =
            "A neon storefront at night.\n\nThe text on the sign says \"OPEN\".\n\nstorefront, neon\n";
        let parsed = parse_sidecar(content);
        assert_eq!(
            parsed.description,
            "A neon storefront at night.\n\nThe text on the sign says \"OPEN\"."
        );
        assert_eq!(parsed.tags, vec!["storefront", "neon"]);
    }

    #[test]
    fn test_write_sidecar_atomic() {
        let dir = tempfile::tempdir().unwrap();
        let media_path = dir.path().join("photo.jpg");
        std::fs::write(&media_path, b"fake image").unwrap();

        write_sidecar(&media_path, "A test description.\n\ntag1, tag2\n").unwrap();

        let sidecar_path = dir.path().join("photo.txt");
        assert!(sidecar_path.exists());

        let content = std::fs::read_to_string(&sidecar_path).unwrap();
        assert!(content.contains("A test description."));
        assert!(content.contains("tag1, tag2"));

        // Tmp file should not remain
        assert!(!dir.path().join("photo.txt.tmp").exists());
    }

    #[test]
    fn test_has_sidecar() {
        let dir = tempfile::tempdir().unwrap();
        let media_path = dir.path().join("photo.jpg");
        std::fs::write(&media_path, b"fake").unwrap();

        assert!(!has_sidecar(&media_path));

        std::fs::write(dir.path().join("photo.txt"), "description").unwrap();
        assert!(has_sidecar(&media_path));
    }

    #[test]
    fn looping_vlm_tag_list_is_deduped_and_capped() {
        // What Qwen3-VL-4B wrote for DSC00001 before the grammar: a loop.
        let mut raw = String::from("DESCRIPTION:\nTwo boys in a chair.\n\nTAGS:\nboys, twins, home");
        for _ in 0..40 {
            raw.push_str(", sibling focus, sibling attention, Sibling Focus");
        }
        let (_, tags, _) = parse_vlm_output(&raw);
        assert_eq!(tags, vec!["boys", "twins", "home", "sibling focus", "sibling attention"]);

        let many: Vec<String> = (0..60).map(|i| format!("tag{i}")).collect();
        let raw = format!("DESCRIPTION:\nA room.\n\nTAGS:\n{}", many.join(", "));
        let (_, tags, _) = parse_vlm_output(&raw);
        assert_eq!(tags.len(), MAX_VLM_TAGS);
        assert_eq!(tags[0], "tag0");
    }

    #[test]
    fn sidecar_collision_keeps_the_extension() {
        // `photo.jpg` + `photo.png` in one folder: each gets its own sidecar,
        // and each resolves back to its own description.
        let dir = tempfile::tempdir().unwrap();
        let jpg = dir.path().join("photo.jpg");
        let png = dir.path().join("photo.png");
        std::fs::write(&jpg, b"j").unwrap();
        std::fs::write(&png, b"p").unwrap();

        assert_eq!(sidecar_write_path(&jpg), dir.path().join("photo.jpg.txt"));
        assert_eq!(sidecar_write_path(&png), dir.path().join("photo.png.txt"));

        let a = write_sidecar(&jpg, "the jpeg\n").unwrap();
        let b = write_sidecar(&png, "the png\n").unwrap();
        assert_ne!(a, b);
        assert_eq!(read_sidecar(&jpg).unwrap().description, "the jpeg");
        assert_eq!(read_sidecar(&png).unwrap().description, "the png");
        assert!(!dir.path().join("photo.txt").exists());
    }

    #[test]
    fn sidecar_without_collision_uses_the_stem() {
        let dir = tempfile::tempdir().unwrap();
        let jpg = dir.path().join("photo.jpg");
        std::fs::write(&jpg, b"j").unwrap();
        // A non-media neighbour with the same stem is not a collision.
        std::fs::write(dir.path().join("photo.json"), b"{}").unwrap();

        assert_eq!(sidecar_write_path(&jpg), dir.path().join("photo.txt"));
        assert_eq!(write_sidecar(&jpg, "x\n").unwrap(), dir.path().join("photo.txt"));
        assert_eq!(sidecar_read_path(&jpg), Some(dir.path().join("photo.txt")));
    }

    #[test]
    fn sidecar_legacy_name_beside_a_collision() {
        // A legacy `photo.txt` written before `photo.png` arrived: once the
        // folder holds a collision, every new write keeps the extension (a
        // forced re-analysis deletes the legacy file first, so an image never
        // ends up with two descriptions), and an existing exact-name sidecar
        // is always reused.
        let dir = tempfile::tempdir().unwrap();
        let jpg = dir.path().join("photo.jpg");
        std::fs::write(&jpg, b"j").unwrap();
        std::fs::write(dir.path().join("photo.txt"), "legacy\n").unwrap();
        let png = dir.path().join("photo.png");
        std::fs::write(&png, b"p").unwrap();

        assert_eq!(sidecar_write_path(&jpg), dir.path().join("photo.jpg.txt"));
        assert_eq!(sidecar_write_path(&png), dir.path().join("photo.png.txt"));
        assert_eq!(sidecar_read_path(&jpg), Some(dir.path().join("photo.txt")));
        std::fs::write(dir.path().join("photo.jpg.txt"), "exact\n").unwrap();
        assert_eq!(sidecar_write_path(&jpg), dir.path().join("photo.jpg.txt"));
        assert_eq!(sidecar_read_path(&jpg), Some(dir.path().join("photo.jpg.txt")));
        // Legacy ambiguity, documented: until the png has a sidecar of its
        // own, the plain `photo.txt` resolves for it too (the read rule only
        // prefers the exact name; it does not probe the folder).
        assert_eq!(sidecar_read_path(&png), Some(dir.path().join("photo.txt")));
        write_sidecar(&png, "the png\n").unwrap();
        assert_eq!(sidecar_read_path(&png), Some(dir.path().join("photo.png.txt")));
    }

    #[test]
    fn test_read_sidecar() {
        let dir = tempfile::tempdir().unwrap();
        let media_path = dir.path().join("photo.jpg");
        std::fs::write(&media_path, b"fake").unwrap();
        std::fs::write(
            dir.path().join("photo.txt"),
            "A cat on a windowsill.\n\ncat, window, indoor",
        )
        .unwrap();

        let parsed = read_sidecar(&media_path).unwrap();
        assert_eq!(parsed.description, "A cat on a windowsill.");
        assert_eq!(parsed.tags.len(), 3);
    }

    #[test]
    fn test_roundtrip_format_parse() {
        let desc = "A woman jogging through a sunlit park path.";
        let tags = vec![
            "1girl".to_string(),
            "jogging".to_string(),
            "park".to_string(),
        ];

        let formatted = format_sidecar(desc, None, &tags);
        let parsed = parse_sidecar(&formatted);

        assert_eq!(parsed.description, desc);
        assert_eq!(parsed.tags, tags);
    }
}
