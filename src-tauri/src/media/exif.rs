//! Image-file metadata extraction for VLM prompt enrichment.
//!
//! Two dependency-free sources:
//! - **EXIF + PNG text chunks via the vendored FFmpeg**: the image decoders
//!   (mjpeg/webp/tiff/png) attach parsed EXIF entries — and PNG tEXt/zTXt
//!   chunks, where ComfyUI/A1111 store generation parameters — to the decoded
//!   frame's metadata dictionary. Same libraries `probe.rs` already links.
//! - **XMP via a std-only byte scan**: FFmpeg cannot read XMP from still
//!   images (only the MOV/MP4 demuxer exports XMP), but Lightroom-style
//!   exports keep creator keywords (`dc:subject`) — and, for PNG, even the
//!   camera settings — only in the XMP packet. The packet is plain XML at a
//!   well-known marker, so a small scan suffices.
//!
//! Everything here is best-effort: failures yield an empty result, never an
//! error — analysis must not fail because metadata didn't parse. GPS tags are
//! deliberately dropped (sidecar-adjacent data can travel with story packages,
//! and a local VLM can't geocode anyway).

use std::path::Path;

use ffmpeg_next as ffmpeg;

/// Longest AI-generation-parameters excerpt fed to the prompt.
const GENERATION_PARAMS_MAX_CHARS: usize = 500;
/// Longest caption/comment excerpt fed to the prompt.
const CAPTION_MAX_CHARS: usize = 300;
/// Keyword-count cap — beyond this it's a tag dump, not curation.
const KEYWORDS_MAX: usize = 20;

// Hardening caps — metadata is attacker-controlled input (any file someone
// drops in a media folder), so every path in is bounded: a crafted file must
// not balloon the prompt, spike memory, or stall the pipeline.

/// Per-fact value clamp for scalar strings (camera, lens, location, …).
const FACT_MAX_CHARS: usize = 120;
/// Per-keyword clamp.
const KEYWORD_MAX_CHARS: usize = 80;
/// Only the file's head is scanned for XMP (packets live near the start;
/// a multi-GB "image" must not be slurped into RAM).
const XMP_SCAN_MAX_BYTES: u64 = 32 * 1024 * 1024;
/// Largest XMP packet accepted (JPEG standard packets are ≤64 KB; anything
/// approaching a megabyte is not a real packet).
const XMP_PACKET_MAX_BYTES: usize = 1024 * 1024;
/// Skip the metadata decode entirely for absurd dimensions (decode bombs) —
/// generous: 100 MP covers every real camera including medium format.
const MAX_DECODE_PIXELS: u64 = 100_000_000;

/// Curated metadata for one image, ready for prompt formatting.
#[derive(Debug, Default)]
pub struct ImageMetadata {
    /// Ordered display facts, e.g. `("Camera", "SONY ILCE-7SM3")`.
    pub facts: Vec<(&'static str, String)>,
    /// Creator-authored keywords (XMP `dc:subject`).
    pub keywords: Vec<String>,
    /// AI generation parameters from PNG text chunks (truncated).
    pub generation_params: Option<String>,
}

impl ImageMetadata {
    pub fn is_empty(&self) -> bool {
        self.facts.is_empty() && self.keywords.is_empty() && self.generation_params.is_none()
    }
}

/// Extract everything we can from an image file. Best-effort; never fails.
pub fn extract_image_metadata(path: &Path) -> ImageMetadata {
    let _crumb = crate::fs::breadcrumb::begin("metadata", path);
    let mut curated = Curated::default();
    let mut keywords = Vec::new();
    let mut generation_params = None;

    // FFmpeg first — the authoritative EXIF decode wins over XMP on conflicts.
    if let Some(dict) = ffmpeg_frame_metadata(path) {
        for (key, value) in &dict {
            curated.absorb(key, value);
        }
        generation_params = generation_params_from(&dict);
    }

    if let Some(bytes) = read_prefix(path, XMP_SCAN_MAX_BYTES) {
        if let Some(xmp) = extract_xmp(&bytes) {
            keywords = xmp
                .keywords
                .into_iter()
                .map(|k| truncate_chars(&clean_text(&k), KEYWORD_MAX_CHARS))
                .filter(|k| !k.is_empty())
                .collect();
            keywords.truncate(KEYWORDS_MAX);
            for (key, value) in &xmp.props {
                curated.absorb(key, value); // fills only gaps FFmpeg left
            }
        }
    }

    ImageMetadata {
        facts: curated.into_facts(),
        keywords,
        generation_params,
    }
}

/// Render the metadata as a prompt section, or `None` if there is nothing.
pub fn format_metadata_block(meta: &ImageMetadata) -> Option<String> {
    if meta.is_empty() {
        return None;
    }

    let mut block = String::from(
        "FILE METADATA (embedded in the image file; may be incomplete or wrong — treat as hints, not ground truth):\n",
    );
    if !meta.keywords.is_empty() {
        block.push_str(&format!("- Creator's keywords: {}\n", meta.keywords.join(", ")));
    }
    for (label, value) in &meta.facts {
        block.push_str(&format!("- {}: {}\n", label, value));
    }
    if let Some(params) = &meta.generation_params {
        block.push_str(&format!("- AI generation parameters: {}\n", params));
    }

    block.push_str(
        "\nCombine these hints with what you see and state the conclusions as plain fact: a wide focal \
         length means a wide shot; a long lens or wide aperture means shallow depth of field and bokeh; \
         a dedicated camera and lens means a professional photo; a phone model means a smartphone photo; \
         flash fired means flash photography; the capture time tells you day or night; the location \
         tells you the real place — name it. Drop any hint the image itself contradicts. ",
    );
    if !meta.keywords.is_empty() {
        block.push_str("Include the creator's keywords in TAGS unless the image contradicts them. ");
    }
    if meta.generation_params.is_some() {
        block.push_str(
            "Generation parameters mean the image is AI-generated — reflect that in the art style and tags. ",
        );
    }
    block.push_str(
        "Never mention, repeat, or summarize the metadata, file information, or camera settings \
         themselves anywhere in your output, and never add a metadata section — fold every conclusion \
         into DESCRIPTION and TAGS as direct observations of the image, and end your output after \
         the tag list.",
    );

    Some(block)
}

// ── FFmpeg frame metadata ─────────────────────────────────────────────────────

/// Decode the first frame and return its metadata dictionary.
///
/// FFmpeg's image decoders parse EXIF (JPEG/WebP/TIFF) and text chunks (PNG)
/// into per-frame metadata; a single decoded frame is the only way to reach it.
fn ffmpeg_frame_metadata(path: &Path) -> Option<Vec<(String, String)>> {
    ffmpeg::init().ok()?;

    let mut ictx = ffmpeg::format::input(&path).ok()?;
    let (stream_index, params) = {
        let stream = ictx.streams().best(ffmpeg::media::Type::Video)?;
        (stream.index(), stream.parameters())
    };

    let mut decoder = ffmpeg::codec::context::Context::from_parameters(params)
        .ok()?
        .decoder()
        .video()
        .ok()?;

    // Decode-bomb guard: refuse to materialize absurd frames just for metadata.
    let pixels = decoder.width() as u64 * decoder.height() as u64;
    if pixels > MAX_DECODE_PIXELS {
        log::warn!(
            "Skipping metadata decode of {} — {}x{} exceeds the pixel cap",
            path.display(),
            decoder.width(),
            decoder.height()
        );
        return None;
    }

    let mut frame = ffmpeg::frame::Video::empty();
    for (stream, packet) in ictx.packets() {
        if stream.index() != stream_index {
            continue;
        }
        if decoder.send_packet(&packet).is_err() {
            break;
        }
        if decoder.receive_frame(&mut frame).is_ok() {
            return Some(collect_dict(&frame));
        }
    }

    // Some decoders only emit the frame on flush.
    let _ = decoder.send_eof();
    if decoder.receive_frame(&mut frame).is_ok() {
        return Some(collect_dict(&frame));
    }
    None
}

fn collect_dict(frame: &ffmpeg::frame::Video) -> Vec<(String, String)> {
    frame
        .metadata()
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

/// Pull AI generation parameters (A1111 `parameters`, ComfyUI `prompt`) from
/// PNG text chunks. The `workflow` chunk is skipped — it's a huge JSON graph.
fn generation_params_from(dict: &[(String, String)]) -> Option<String> {
    for wanted in ["parameters", "prompt"] {
        if let Some((_, value)) = dict.iter().find(|(k, _)| k.eq_ignore_ascii_case(wanted)) {
            let cleaned = clean_text(value);
            if !cleaned.is_empty() {
                return Some(truncate_chars(&cleaned, GENERATION_PARAMS_MAX_CHARS));
            }
        }
    }
    None
}

// ── Curation ──────────────────────────────────────────────────────────────────

/// Gap-filling accumulator: `absorb` only sets fields that are still empty, so
/// calling it with FFmpeg's EXIF first and XMP second gives EXIF precedence.
#[derive(Debug, Default)]
struct Curated {
    make: Option<String>,
    model: Option<String>,
    lens: Option<String>,
    lens_spec: Option<String>,
    aperture: Option<f64>,
    exposure: Option<f64>,
    focal: Option<f64>,
    focal35: Option<f64>,
    iso: Option<String>,
    flash: Option<String>,
    light_source: Option<String>,
    file_source: Option<String>,
    taken: Option<String>,
    sublocation: Option<String>,
    city: Option<String>,
    state: Option<String>,
    country: Option<String>,
    creator_tool: Option<String>,
    caption: Option<String>,
    user_comment: Option<String>,
}

impl Curated {
    fn absorb(&mut self, key: &str, value: &str) {
        // XMP keys carry a namespace prefix ("exif:FNumber"); FFmpeg 8 prefixes
        // sub-IFD tags with the IFD ("ExifIFD/FNumber" — FFmpeg 7 sent bare
        // "FNumber"). Strip both, or every Exif-IFD fact (aperture, shutter,
        // focal length, flash, date) silently vanishes with the vendored build.
        let local = key
            .rsplit([':', '/'])
            .next()
            .unwrap_or(key)
            .to_ascii_lowercase();
        if local.contains("gps") {
            return;
        }
        let value = value.trim();
        if value.is_empty() {
            return;
        }

        match local.as_str() {
            "make" => set_if_empty(&mut self.make, value),
            "model" => set_if_empty(&mut self.model, value),
            "lensmodel" | "lens" => set_if_empty(&mut self.lens, value),
            "lensspecification" | "lensinfo" => {
                if self.lens_spec.is_none() {
                    self.lens_spec = format_lens_spec(value);
                }
            }
            // Numeric fields carry plausibility ranges: a value outside what
            // any real camera produces is garbage metadata and gets dropped.
            "fnumber" => {
                if self.aperture.is_none() {
                    self.aperture = parse_rational(value).filter(|v| (0.5..=512.0).contains(v));
                }
            }
            "exposuretime" => {
                if self.exposure.is_none() {
                    self.exposure = parse_rational(value).filter(|v| (1e-6..=3600.0).contains(v));
                }
            }
            "focallength" => {
                if self.focal.is_none() {
                    self.focal = parse_rational(value).filter(|v| (0.1..=100_000.0).contains(v));
                }
            }
            "focallengthin35mmfilm" | "focallengthin35mmformat" => {
                if self.focal35.is_none() {
                    self.focal35 = parse_rational(value).filter(|v| (0.1..=100_000.0).contains(v));
                }
            }
            "isospeedratings" | "photographicsensitivity" => {
                if self.iso.is_none() {
                    // Real ISO values are at most 7 digits (ISO 3-4,000,000).
                    self.iso = first_integer(value).filter(|d| d.len() <= 7);
                }
            }
            "flash" => {
                if self.flash.is_none() {
                    self.flash = flash_from_bitmask(value);
                }
            }
            "fired" => {
                if self.flash.is_none() {
                    self.flash = match value.to_ascii_lowercase().as_str() {
                        "true" | "1" => Some("fired".to_string()),
                        "false" | "0" => Some("did not fire".to_string()),
                        _ => None,
                    };
                }
            }
            "lightsource" => {
                if self.light_source.is_none() {
                    self.light_source = light_source_name(value);
                }
            }
            "filesource" => {
                if self.file_source.is_none() {
                    self.file_source = file_source_name(value);
                }
            }
            "location" => set_if_empty(&mut self.sublocation, value),
            "city" => set_if_empty(&mut self.city, value),
            "state" | "province-state" => set_if_empty(&mut self.state, value),
            "country" | "country-primarylocationname" => set_if_empty(&mut self.country, value),
            "creatortool" | "software" => set_if_empty(&mut self.creator_tool, value),
            "datetimeoriginal" => set_if_empty(&mut self.taken, &normalize_datetime(value)),
            "createdate" => {
                if self.taken.is_none() {
                    self.taken = Some(normalize_datetime(value));
                }
            }
            "imagedescription" | "description" => set_if_empty(&mut self.caption, value),
            "usercomment" => {
                let cleaned = clean_user_comment(value);
                if !cleaned.is_empty() {
                    set_if_empty(&mut self.user_comment, &cleaned);
                }
            }
            _ => {}
        }
    }

    fn into_facts(self) -> Vec<(&'static str, String)> {
        let mut facts = Vec::new();

        let camera = match (self.make, self.model) {
            (Some(make), Some(model)) => {
                // Many models already embed the brand ("NIKON D750" with make
                // "NIKON CORPORATION") — compare against the make's first word.
                let brand = make.split_whitespace().next().unwrap_or(&make).to_ascii_lowercase();
                if model.to_ascii_lowercase().contains(&brand) {
                    Some(model)
                } else {
                    Some(format!("{} {}", make, model))
                }
            }
            (make, model) => make.or(model),
        };
        if let Some(camera) = camera {
            facts.push(("Camera", camera));
        }
        if let Some(lens) = self.lens.or(self.lens_spec) {
            facts.push(("Lens", lens));
        }
        if let Some(aperture) = self.aperture {
            facts.push(("Aperture", format!("f/{}", trim_decimal(aperture))));
        }
        if let Some(exposure) = self.exposure {
            facts.push(("Shutter", fmt_exposure(exposure)));
        }
        if let Some(focal) = self.focal {
            let mut text = format!("{:.0} mm", focal);
            if let Some(focal35) = self.focal35 {
                if (focal35 - focal).abs() > 1.0 {
                    text.push_str(&format!(" ({:.0} mm full-frame equivalent)", focal35));
                }
            }
            facts.push(("Focal length", text));
        } else if let Some(focal35) = self.focal35 {
            facts.push(("Focal length", format!("{:.0} mm (full-frame equivalent)", focal35)));
        }
        if let Some(iso) = self.iso {
            facts.push(("ISO", iso));
        }
        if let Some(flash) = self.flash {
            facts.push(("Flash", flash));
        }
        if let Some(light) = self.light_source {
            facts.push(("Light source", light));
        }
        if let Some(taken) = self.taken {
            facts.push(("Taken", taken));
        }
        let location: Vec<String> = [self.sublocation, self.city, self.state, self.country]
            .into_iter()
            .flatten()
            .collect();
        if !location.is_empty() {
            facts.push(("Location", location.join(", ")));
        }
        if let Some(source) = self.file_source {
            facts.push(("Source", source));
        }
        if let Some(tool) = self.creator_tool {
            facts.push(("Created with", tool));
        }
        if let Some(caption) = self.caption.or(self.user_comment) {
            facts.push(("Caption", truncate_chars(&clean_text(&caption), CAPTION_MAX_CHARS)));
        }

        facts
    }
}

fn set_if_empty(slot: &mut Option<String>, value: &str) {
    if slot.is_some() {
        return;
    }
    // Every free-text value is attacker-controlled: strip control characters,
    // collapse whitespace, and clamp before it can reach the prompt.
    let cleaned = truncate_chars(&clean_text(value), FACT_MAX_CHARS);
    if !cleaned.is_empty() {
        *slot = Some(cleaned);
    }
}

// ── Value normalization ───────────────────────────────────────────────────────

/// Parse "32/10", "32:10", or "3.2" — EXIF rationals arrive in all three
/// spellings depending on the producer. Non-finite results ("1e999", "NaN")
/// are rejected — they'd format as garbage and only appear in crafted files.
fn parse_rational(s: &str) -> Option<f64> {
    let s = s.trim();
    for sep in ['/', ':'] {
        if let Some((num, den)) = s.split_once(sep) {
            let num: f64 = num.trim().parse().ok()?;
            let den: f64 = den.trim().parse().ok()?;
            if den == 0.0 {
                return None;
            }
            return Some(num / den).filter(|v| v.is_finite());
        }
    }
    s.parse().ok().filter(|v: &f64| v.is_finite())
}

fn trim_decimal(v: f64) -> String {
    let s = format!("{:.1}", v);
    s.strip_suffix(".0").map(str::to_string).unwrap_or(s)
}

fn fmt_exposure(secs: f64) -> String {
    if secs > 0.0 && secs < 1.0 {
        format!("1/{} s", (1.0 / secs).round() as i64)
    } else {
        format!("{} s", trim_decimal(secs))
    }
}

/// EXIF Flash is a bitmask: bit 0 = fired, bit 5 = no flash function present.
fn flash_from_bitmask(value: &str) -> Option<String> {
    let v: u32 = value.trim().parse().ok()?;
    if v & 0x20 != 0 {
        return None;
    }
    Some(if v & 1 == 1 { "fired" } else { "did not fire" }.to_string())
}

/// EXIF LightSource enum → human name. Unknown/other values are omitted
/// rather than fed to the VLM as bare numbers.
fn light_source_name(value: &str) -> Option<String> {
    let name = match value.trim().parse::<u32>().ok()? {
        1 => "daylight",
        2 => "fluorescent",
        3 => "tungsten (incandescent)",
        4 => "flash",
        9 => "fine weather",
        10 => "cloudy",
        11 => "shade",
        12 => "daylight fluorescent",
        13 => "day white fluorescent",
        14 => "cool white fluorescent",
        15 => "white fluorescent",
        24 => "studio tungsten",
        _ => return None,
    };
    Some(name.to_string())
}

/// EXIF FileSource enum → human name (3 = the photo came off a camera).
fn file_source_name(value: &str) -> Option<String> {
    let name = match value.trim().parse::<u32>().ok()? {
        1 => "film scanner",
        2 => "print scanner",
        3 => "digital camera",
        _ => return None,
    };
    Some(name.to_string())
}

/// EXIF LensSpecification is four rationals: min/max focal, min/max aperture
/// ("24/1 70/1 28/10 28/10" → "24-70 mm f/2.8"). Used only when no lens model
/// string is available.
fn format_lens_spec(value: &str) -> Option<String> {
    let parts: Vec<f64> = value
        .split([' ', ','])
        .filter(|t| !t.trim().is_empty())
        .filter_map(|t| parse_rational(t))
        .collect();
    if parts.len() != 4 {
        return None;
    }
    let (f_min, f_max, a_min, a_max) = (parts[0], parts[1], parts[2], parts[3]);
    if f_min <= 0.0 || f_max <= 0.0 {
        return None;
    }
    let focal = if (f_max - f_min).abs() < 0.5 {
        format!("{:.0} mm", f_min)
    } else {
        format!("{:.0}-{:.0} mm", f_min, f_max)
    };
    let aperture = if a_min <= 0.0 {
        String::new()
    } else if (a_max - a_min).abs() < 0.05 {
        format!(" f/{}", trim_decimal(a_min))
    } else {
        format!(" f/{}-{}", trim_decimal(a_min), trim_decimal(a_max))
    };
    Some(format!("{}{}", focal, aperture))
}

/// EXIF dates use "2025:11:30 13:46:58" — swap the date colons for dashes.
fn normalize_datetime(value: &str) -> String {
    let b = value.as_bytes();
    if b.len() >= 10 && b[4] == b':' && b[7] == b':' {
        let mut s = value.to_string();
        s.replace_range(4..5, "-");
        s.replace_range(7..8, "-");
        s
    } else {
        value.to_string()
    }
}

fn first_integer(value: &str) -> Option<String> {
    value
        .split(|c: char| !c.is_ascii_digit())
        .find(|t| !t.is_empty())
        .map(str::to_string)
}

/// EXIF UserComment starts with an 8-byte charset marker ("ASCII\0\0\0", …)
/// that some producers leak into the string form.
fn clean_user_comment(value: &str) -> String {
    let trimmed = value.trim_start_matches(['\0', ' ']);
    let trimmed = ["ASCII", "UNICODE", "JIS"]
        .iter()
        .find_map(|prefix| trimmed.strip_prefix(prefix))
        .unwrap_or(trimmed);
    clean_text(trimmed.trim_start_matches(['\0', ' ']))
}

/// Single-line, control-character-free text for prompt embedding.
fn clean_text(value: &str) -> String {
    let collapsed: String = value
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    collapsed.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let cut: String = s.chars().take(max).collect();
    format!("{}…", cut.trim_end())
}

// ── XMP scan (std-only) ───────────────────────────────────────────────────────

/// Facts pulled from an XMP packet. Best-effort by design: no XML parser, no
/// entity handling beyond the basic five, no Extended-XMP reassembly — odd
/// packets just yield nothing.
#[derive(Debug, Default, PartialEq)]
struct XmpFacts {
    keywords: Vec<String>,
    /// Namespaced property → value, e.g. ("exif:FNumber", "32/10").
    props: Vec<(String, String)>,
}

/// XMP properties worth pulling. Attribute form (`exif:FNumber="32/10"`) and
/// element form (`<exif:FNumber>32/10</exif:FNumber>`) both occur in the wild.
const XMP_PROPS: &[&str] = &[
    "exif:FNumber",
    "exif:ExposureTime",
    "exif:FocalLength",
    "exif:FocalLengthIn35mmFilm",
    "exif:ISOSpeedRatings",
    "exif:Fired",
    "exif:LightSource",
    "exif:FileSource",
    "exif:DateTimeOriginal",
    "exifEX:LensModel",
    "tiff:Make",
    "tiff:Model",
    "aux:Lens",
    "xmp:CreateDate",
    "xmp:CreatorTool",
    "photoshop:City",
    "photoshop:State",
    "photoshop:Country",
    "Iptc4xmpCore:Location",
    "dc:description",
];

/// Read at most `max` bytes from the head of the file.
fn read_prefix(path: &Path, max: u64) -> Option<Vec<u8>> {
    use std::io::Read;
    let file = std::fs::File::open(path).ok()?;
    let mut buf = Vec::new();
    file.take(max).read_to_end(&mut buf).ok()?;
    Some(buf)
}

fn extract_xmp(bytes: &[u8]) -> Option<XmpFacts> {
    let start = find_subslice(bytes, b"<x:xmpmeta")?;
    // Only accept the close marker within a sane packet size — an unterminated
    // or absurdly large "packet" is garbage, not metadata.
    let window = &bytes[start..(start + XMP_PACKET_MAX_BYTES).min(bytes.len())];
    let end = start + find_subslice(window, b"</x:xmpmeta>")? + b"</x:xmpmeta>".len();
    let xml = String::from_utf8_lossy(&bytes[start..end]);

    let mut facts = XmpFacts::default();

    if let Some(subject) = element_inner(&xml, "dc:subject") {
        facts.keywords = rdf_li_items(subject);
    }

    for name in XMP_PROPS {
        let value = attribute_value(&xml, name).or_else(|| {
            element_inner(&xml, name).map(|inner| {
                // Values are often wrapped in rdf:Alt/rdf:Seq containers.
                if inner.contains('<') {
                    rdf_li_items(inner).into_iter().next().unwrap_or_default()
                } else {
                    unescape_xml(inner.trim())
                }
            })
        });
        if let Some(value) = value {
            if !value.is_empty() {
                facts.props.push((name.to_string(), value));
            }
        }
    }

    if facts.keywords.is_empty() && facts.props.is_empty() {
        None
    } else {
        Some(facts)
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// Inner text/XML of `<name …>…</name>`, or `None` (including self-closing).
fn element_inner<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{}", name);
    let close = format!("</{}>", name);
    let mut search_from = 0;
    while let Some(rel) = xml[search_from..].find(&open) {
        let at = search_from + rel;
        let after = at + open.len();
        // Guard against prefix matches (<dc:subject vs <dc:subjectcode).
        match xml[after..].chars().next() {
            Some('>') | Some(' ') | Some('\t') | Some('\n') | Some('\r') | Some('/') => {}
            _ => {
                search_from = after;
                continue;
            }
        }
        let tag_end = after + xml[after..].find('>')?;
        if xml[..tag_end].ends_with('/') {
            return None; // self-closing → no inner content
        }
        let inner_start = tag_end + 1;
        let inner_end = inner_start + xml[inner_start..].find(&close)?;
        return Some(&xml[inner_start..inner_end]);
    }
    None
}

/// Value of `name="…"` anywhere in the packet (Lightroom's compact form).
fn attribute_value(xml: &str, name: &str) -> Option<String> {
    let pattern = format!("{}=\"", name);
    let at = xml.find(&pattern)? + pattern.len();
    let end = at + xml[at..].find('"')?;
    Some(unescape_xml(&xml[at..end]))
}

/// All `<rdf:li …>text</rdf:li>` items inside a container fragment.
fn rdf_li_items(fragment: &str) -> Vec<String> {
    let mut items = Vec::new();
    let mut rest = fragment;
    while let Some(at) = rest.find("<rdf:li") {
        let Some(tag_end) = rest[at..].find('>') else { break };
        let inner_start = at + tag_end + 1;
        let Some(len) = rest[inner_start..].find("</rdf:li>") else { break };
        let item = unescape_xml(rest[inner_start..inner_start + len].trim());
        if !item.is_empty() {
            items.push(item);
        }
        rest = &rest[inner_start + len + "</rdf:li>".len()..];
    }
    items
}

fn unescape_xml(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

// ── Tests ─────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rationals_parse_in_all_spellings() {
        assert_eq!(parse_rational("32/10"), Some(3.2));
        assert_eq!(parse_rational("32:10"), Some(3.2));
        assert_eq!(parse_rational("3.2"), Some(3.2));
        assert_eq!(parse_rational("1/160"), Some(1.0 / 160.0));
        assert_eq!(parse_rational("1/0"), None);
        assert_eq!(parse_rational("ILCE-7SM3"), None);
    }

    #[test]
    fn value_formatting() {
        assert_eq!(trim_decimal(3.2), "3.2");
        assert_eq!(trim_decimal(8.0), "8");
        assert_eq!(fmt_exposure(1.0 / 160.0), "1/160 s");
        assert_eq!(fmt_exposure(2.5), "2.5 s");
        assert_eq!(normalize_datetime("2025:11:30 13:46:58"), "2025-11-30 13:46:58");
        assert_eq!(normalize_datetime("2025-11-30T13:46:58"), "2025-11-30T13:46:58");
    }

    #[test]
    fn flash_bitmask() {
        assert_eq!(flash_from_bitmask("1"), Some("fired".to_string()));
        assert_eq!(flash_from_bitmask("9"), Some("fired".to_string()));
        assert_eq!(flash_from_bitmask("16"), Some("did not fire".to_string()));
        assert_eq!(flash_from_bitmask("32"), None); // no flash function present
        assert_eq!(flash_from_bitmask("Fired"), None);
    }

    #[test]
    fn enum_mappings() {
        assert_eq!(light_source_name("4"), Some("flash".to_string()));
        assert_eq!(light_source_name("10"), Some("cloudy".to_string()));
        assert_eq!(light_source_name("0"), None);
        assert_eq!(light_source_name("Daylight"), None);
        assert_eq!(file_source_name("3"), Some("digital camera".to_string()));
        assert_eq!(file_source_name("7"), None);
    }

    #[test]
    fn lens_spec_formatting() {
        assert_eq!(format_lens_spec("24/1 70/1 28/10 28/10"), Some("24-70 mm f/2.8".to_string()));
        assert_eq!(format_lens_spec("50/1 50/1 18/10 18/10"), Some("50 mm f/1.8".to_string()));
        assert_eq!(format_lens_spec("18/1 55/1 35/10 56/10"), Some("18-55 mm f/3.5-5.6".to_string()));
        assert_eq!(format_lens_spec("not a spec"), None);
    }

    #[test]
    fn location_joins_iptc_fields() {
        let mut curated = Curated::default();
        curated.absorb("photoshop:City", "Cancun");
        curated.absorb("photoshop:State", "Quintana Roo");
        curated.absorb("photoshop:Country", "Mexico");
        let facts = curated.into_facts();
        assert!(facts.contains(&("Location", "Cancun, Quintana Roo, Mexico".to_string())));
    }

    #[test]
    fn user_comment_charset_prefix_is_stripped() {
        assert_eq!(clean_user_comment("ASCII\0\0\0hello world"), "hello world");
        assert_eq!(clean_user_comment("plain comment"), "plain comment");
        assert_eq!(clean_user_comment("ASCII\0\0\0"), "");
    }

    /// Lightroom's compact attribute form, as seen in real exports.
    #[test]
    fn xmp_attribute_form() {
        let xml = br#"junk<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF>
            <rdf:Description exif:FNumber="32/10" exif:FocalLength="500/10"
                exif:ExposureTime="1/160" tiff:Model="ILCE-7SM3" xmp:CreateDate="2025-11-30T13:46:58">
            <dc:subject><rdf:Bag><rdf:li>2025</rdf:li><rdf:li>family</rdf:li><rdf:li>portrait</rdf:li></rdf:Bag></dc:subject>
            </rdf:Description></rdf:RDF></x:xmpmeta>trailing junk"#;
        let facts = extract_xmp(xml).expect("XMP packet should parse");
        assert_eq!(facts.keywords, vec!["2025", "family", "portrait"]);
        let get = |name: &str| {
            facts
                .props
                .iter()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(get("exif:FNumber"), Some("32/10"));
        assert_eq!(get("tiff:Model"), Some("ILCE-7SM3"));
        assert_eq!(get("xmp:CreateDate"), Some("2025-11-30T13:46:58"));
    }

    #[test]
    fn xmp_element_form_and_containers() {
        let xml = br#"<x:xmpmeta><rdf:Description>
            <exif:FNumber>28/10</exif:FNumber>
            <exif:ISOSpeedRatings><rdf:Seq><rdf:li>100</rdf:li></rdf:Seq></exif:ISOSpeedRatings>
            <dc:description><rdf:Alt><rdf:li xml:lang="x-default">Sunset &amp; waves</rdf:li></rdf:Alt></dc:description>
            <exif:Flash exif:Fired="False"/>
            </rdf:Description></x:xmpmeta>"#;
        let facts = extract_xmp(xml).expect("XMP packet should parse");
        let get = |name: &str| {
            facts
                .props
                .iter()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(get("exif:FNumber"), Some("28/10"));
        assert_eq!(get("exif:ISOSpeedRatings"), Some("100"));
        assert_eq!(get("dc:description"), Some("Sunset & waves"));
        assert_eq!(get("exif:Fired"), Some("False"));
    }

    #[test]
    fn xmp_garbage_yields_none() {
        assert_eq!(extract_xmp(b"no packet here"), None);
        assert_eq!(extract_xmp(b"<x:xmpmeta>unterminated"), None);
        assert_eq!(extract_xmp(b"<x:xmpmeta></x:xmpmeta>"), None); // empty packet
    }

    /// A "packet" whose close marker sits beyond the size cap is rejected —
    /// a crafted file must not make the scanner chew through gigabytes.
    #[test]
    fn oversized_xmp_packet_is_rejected() {
        let mut bomb = b"<x:xmpmeta".to_vec();
        bomb.resize(bomb.len() + XMP_PACKET_MAX_BYTES + 100, b'A');
        bomb.extend_from_slice(b"<dc:subject><rdf:Bag><rdf:li>evil</rdf:li></rdf:Bag></dc:subject></x:xmpmeta>");
        assert_eq!(extract_xmp(&bomb), None);
    }

    /// Attacker-controlled strings are clamped and control-stripped before
    /// they can reach the prompt.
    #[test]
    fn garbage_values_are_clamped_or_dropped() {
        let mut curated = Curated::default();
        curated.absorb("Model", &"X".repeat(50_000)); // 50 KB "camera model"
        curated.absorb("Make", "Evil\x1b[2Jvendor\0name"); // ANSI/NUL smuggling
        curated.absorb("FNumber", "99999"); // implausible aperture
        curated.absorb("ExposureTime", "1e999"); // non-finite
        curated.absorb("FocalLength", "-50"); // negative focal length
        curated.absorb("exif:ISOSpeedRatings", "999999999999999"); // absurd ISO
        let facts = curated.into_facts();

        let camera = facts.iter().find(|(l, _)| *l == "Camera").map(|(_, v)| v).unwrap();
        assert!(camera.chars().count() <= 2 * FACT_MAX_CHARS + 1, "camera not clamped: {} chars", camera.len());
        assert!(!camera.contains('\x1b') && !camera.contains('\0'), "control chars survived: {camera:?}");
        assert!(!facts.iter().any(|(l, _)| *l == "Aperture"), "implausible aperture kept");
        assert!(!facts.iter().any(|(l, _)| *l == "Shutter"), "non-finite exposure kept");
        assert!(!facts.iter().any(|(l, _)| *l == "Focal length"), "negative focal kept");
        assert!(!facts.iter().any(|(l, _)| *l == "ISO"), "absurd ISO kept");
    }

    /// Keyword flooding: huge strings truncate, item count caps at KEYWORDS_MAX.
    #[test]
    fn keyword_flood_is_bounded() {
        let mut xml = String::from("<x:xmpmeta><dc:subject><rdf:Bag>");
        for i in 0..500 {
            xml.push_str(&format!("<rdf:li>keyword-{i}-{}</rdf:li>", "y".repeat(1000)));
        }
        xml.push_str("</rdf:Bag></dc:subject></x:xmpmeta>");

        let mut jpeg = {
            let img = image::DynamicImage::new_rgb8(8, 8);
            let mut buf = std::io::Cursor::new(Vec::new());
            img.write_to(&mut buf, image::ImageFormat::Jpeg).unwrap();
            buf.into_inner()
        };
        // XMP appended after the image data — the byte scan still finds it.
        jpeg.extend_from_slice(xml.as_bytes());

        let path = write_temp("flood.jpg", &jpeg);
        let meta = extract_image_metadata(&path);
        let _ = std::fs::remove_file(&path);

        assert_eq!(meta.keywords.len(), KEYWORDS_MAX);
        assert!(meta.keywords.iter().all(|k| k.chars().count() <= KEYWORD_MAX_CHARS + 1));
    }

    #[test]
    fn ffmpeg_exif_wins_over_xmp() {
        let mut curated = Curated::default();
        curated.absorb("FNumber", "1.8"); // FFmpeg's EXIF decode, absorbed first
        curated.absorb("exif:FNumber", "32/10"); // XMP fills gaps only
        curated.absorb("tiff:Model", "ILCE-7SM3");
        let facts = curated.into_facts();
        assert!(facts.contains(&("Aperture", "f/1.8".to_string())));
        assert!(facts.contains(&("Camera", "ILCE-7SM3".to_string())));
    }

    #[test]
    fn gps_is_dropped() {
        let mut curated = Curated::default();
        curated.absorb("GPSLatitude", "37.7749");
        curated.absorb("GPSLongitude", "-122.4194");
        assert!(curated.into_facts().is_empty());
    }

    #[test]
    fn camera_join_avoids_duplicated_make() {
        let mut curated = Curated::default();
        curated.absorb("Make", "NIKON CORPORATION");
        curated.absorb("Model", "NIKON D750");
        // Model already names the make — don't emit "NIKON CORPORATION NIKON D750".
        let mut curated2 = Curated::default();
        curated2.absorb("Make", "SONY");
        curated2.absorb("Model", "ILCE-7SM3");
        assert!(curated.into_facts().contains(&("Camera", "NIKON D750".to_string())));
        assert!(curated2.into_facts().contains(&("Camera", "SONY ILCE-7SM3".to_string())));
    }

    #[test]
    fn generation_params_prefer_parameters_and_skip_workflow() {
        let dict = vec![
            ("workflow".to_string(), "{\"huge\":\"json\"}".to_string()),
            ("prompt".to_string(), "comfy prompt".to_string()),
            ("parameters".to_string(), "a1111 params".to_string()),
        ];
        assert_eq!(generation_params_from(&dict), Some("a1111 params".to_string()));
        let dict = vec![("workflow".to_string(), "{}".to_string())];
        assert_eq!(generation_params_from(&dict), None);
    }

    #[test]
    fn block_formatting() {
        assert_eq!(format_metadata_block(&ImageMetadata::default()), None);

        let meta = ImageMetadata {
            facts: vec![("Camera", "SONY ILCE-7SM3".to_string()), ("Flash", "fired".to_string())],
            keywords: vec!["cancun".to_string(), "wedding".to_string()],
            generation_params: None,
        };
        let block = format_metadata_block(&meta).unwrap();
        assert!(block.contains("- Creator's keywords: cancun, wedding"));
        assert!(block.contains("- Camera: SONY ILCE-7SM3"));
        assert!(block.contains("Include the creator's keywords in TAGS"));
        assert!(block.contains("Combine these hints"));
        assert!(block.contains("Never mention, repeat, or summarize the metadata"));
        assert!(!block.contains("AI-generated"));

        let meta = ImageMetadata {
            facts: vec![],
            keywords: vec![],
            generation_params: Some("masterpiece, 1girl".to_string()),
        };
        let block = format_metadata_block(&meta).unwrap();
        assert!(block.contains("AI-generated"));
        assert!(!block.contains("creator's keywords in TAGS"));
    }

    // ── Full-file fixtures (synthetic, built in-test — no binaries in the repo) ──

    fn le16(v: u16) -> [u8; 2] {
        v.to_le_bytes()
    }
    fn le32(v: u32) -> [u8; 4] {
        v.to_le_bytes()
    }

    fn ifd_entry(tag: u16, typ: u16, count: u32, value_or_offset: u32) -> Vec<u8> {
        let mut e = Vec::with_capacity(12);
        e.extend_from_slice(&le16(tag));
        e.extend_from_slice(&le16(typ));
        e.extend_from_slice(&le32(count));
        e.extend_from_slice(&le32(value_or_offset));
        e
    }

    /// Minimal little-endian TIFF/EXIF payload: Make, Model, and an Exif IFD
    /// with ExposureTime 1/160, FNumber f/3.2, DateTimeOriginal, Flash=fired,
    /// FocalLength 50mm.
    fn build_exif_tiff() -> Vec<u8> {
        const ASCII: u16 = 2;
        const SHORT: u16 = 3;
        const LONG: u16 = 4;
        const RATIONAL: u16 = 5;

        let make = b"TestMake\0";
        let model = b"TestCam 3000\0";
        let datetime = b"2025:11:30 13:46:58\0";

        // Layout (offsets relative to TIFF header start):
        // 0   header (8)
        // 8   IFD0: 3 entries (2 + 36 + 4 = 42) → ends at 50
        // 50  make (9), 59 model (13), 72 Exif IFD: 5 entries (2 + 60 + 4 = 66) → ends at 138
        // 138 ExposureTime rational, 146 FNumber, 154 FocalLength, 162 datetime (20) → 182
        let (make_off, model_off, exif_ifd_off) = (50u32, 59u32, 72u32);
        let (exp_off, fnum_off, focal_off, dt_off) = (138u32, 146u32, 154u32, 162u32);

        let mut t = Vec::new();
        t.extend_from_slice(b"II");
        t.extend_from_slice(&le16(42));
        t.extend_from_slice(&le32(8));

        t.extend_from_slice(&le16(3)); // IFD0 entry count
        t.extend(ifd_entry(0x010F, ASCII, make.len() as u32, make_off));
        t.extend(ifd_entry(0x0110, ASCII, model.len() as u32, model_off));
        t.extend(ifd_entry(0x8769, LONG, 1, exif_ifd_off)); // Exif IFD pointer
        t.extend_from_slice(&le32(0)); // next IFD
        assert_eq!(t.len(), make_off as usize);

        t.extend_from_slice(make);
        t.extend_from_slice(model);
        assert_eq!(t.len(), exif_ifd_off as usize);

        t.extend_from_slice(&le16(5)); // Exif IFD entry count (tags ascending)
        t.extend(ifd_entry(0x829A, RATIONAL, 1, exp_off)); // ExposureTime
        t.extend(ifd_entry(0x829D, RATIONAL, 1, fnum_off)); // FNumber
        t.extend(ifd_entry(0x9003, ASCII, datetime.len() as u32, dt_off)); // DateTimeOriginal
        t.extend(ifd_entry(0x9209, SHORT, 1, 1)); // Flash = fired (inline value)
        t.extend(ifd_entry(0x920A, RATIONAL, 1, focal_off)); // FocalLength
        t.extend_from_slice(&le32(0)); // next IFD
        assert_eq!(t.len(), exp_off as usize);

        for (num, den) in [(1u32, 160u32), (32, 10), (50, 1)] {
            t.extend_from_slice(&le32(num));
            t.extend_from_slice(&le32(den));
        }
        assert_eq!(t.len(), dt_off as usize);
        t.extend_from_slice(datetime);

        t
    }

    fn app1_segment(payload: &[u8]) -> Vec<u8> {
        let len = (payload.len() + 2) as u16;
        let mut seg = vec![0xFF, 0xE1];
        seg.extend_from_slice(&len.to_be_bytes());
        seg.extend_from_slice(payload);
        seg
    }

    /// Tiny JPEG with an EXIF APP1 and an XMP APP1 spliced in after SOI.
    fn build_jpeg_with_metadata() -> Vec<u8> {
        let img = image::DynamicImage::new_rgb8(16, 16);
        let mut jpeg = std::io::Cursor::new(Vec::new());
        img.write_to(&mut jpeg, image::ImageFormat::Jpeg).unwrap();
        let jpeg = jpeg.into_inner();
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8], "encoder must emit SOI first");

        let mut exif_payload = b"Exif\0\0".to_vec();
        exif_payload.extend(build_exif_tiff());

        let xmp_xml = br#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description>
            <dc:subject><rdf:Bag><rdf:li>cancun</rdf:li><rdf:li>wedding</rdf:li></rdf:Bag></dc:subject>
            </rdf:Description></rdf:RDF></x:xmpmeta>"#;
        let mut xmp_payload = b"http://ns.adobe.com/xap/1.0/\0".to_vec();
        xmp_payload.extend_from_slice(xmp_xml);

        let mut out = jpeg[..2].to_vec();
        out.extend(app1_segment(&exif_payload));
        out.extend(app1_segment(&xmp_payload));
        out.extend_from_slice(&jpeg[2..]);
        out
    }

    /// Tiny PNG with an A1111-style `parameters` tEXt chunk before IEND.
    fn build_png_with_parameters() -> Vec<u8> {
        let img = image::DynamicImage::new_rgb8(8, 8);
        let mut png = std::io::Cursor::new(Vec::new());
        img.write_to(&mut png, image::ImageFormat::Png).unwrap();
        let png = png.into_inner();

        let mut chunk_body = b"tEXt".to_vec();
        chunk_body.extend_from_slice(b"parameters\0masterpiece, 1girl, sunset beach");
        let mut chunk = ((chunk_body.len() - 4) as u32).to_be_bytes().to_vec();
        chunk.extend_from_slice(&chunk_body);
        chunk.extend_from_slice(&crc32(&chunk_body).to_be_bytes());

        // IEND is always the trailing 12 bytes; insert the tEXt chunk before it.
        let iend_at = png.len() - 12;
        let mut out = png[..iend_at].to_vec();
        out.extend(chunk);
        out.extend_from_slice(&png[iend_at..]);
        out
    }

    fn crc32(data: &[u8]) -> u32 {
        let mut crc = 0xFFFF_FFFFu32;
        for &byte in data {
            crc ^= byte as u32;
            for _ in 0..8 {
                crc = if crc & 1 != 0 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
            }
        }
        !crc
    }

    fn write_temp(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("agentic_exif_test_{}_{}", std::process::id(), name));
        std::fs::write(&path, bytes).unwrap();
        path
    }

    /// End-to-end through the vendored FFmpeg: EXIF APP1 must surface as frame
    /// metadata and the XMP scan must find the creator keywords. This is the
    /// regression guard that the decode-only FFmpeg build keeps exporting EXIF.
    /// FFmpeg 8.1's frame metadata for the fixture, verbatim (captured
    /// 2026-10-26 from the vendored build): sub-IFD tags are prefixed
    /// `ExifIFD/` and rationals are padded `num:den`. Independent of which
    /// FFmpeg the test binary links, unlike the round-trip below.
    #[test]
    fn ffmpeg8_exif_ifd_keys_are_curated() {
        let mut curated = Curated::default();
        for (k, v) in [
            ("Make", "TestMake"),
            ("Model", "TestCam 3000"),
            ("ExifIFD/ExposureTime", "      1:160    "),
            ("ExifIFD/FNumber", "     32:10     "),
            ("ExifIFD/DateTimeOriginal", "2025:11:30 13:46:58"),
            ("ExifIFD/Flash", "      1"),
            ("ExifIFD/FocalLength", "     50:1      "),
        ] {
            curated.absorb(k, v);
        }
        assert_eq!(curated.aperture, Some(3.2));
        assert_eq!(curated.exposure, Some(1.0 / 160.0));
        assert_eq!(curated.focal, Some(50.0));
        assert_eq!(curated.flash.as_deref(), Some("fired"));
        assert_eq!(curated.taken.as_deref(), Some("2025-11-30 13:46:58"));
    }

    #[test]
    fn jpeg_exif_and_xmp_roundtrip() {
        let path = write_temp("exif.jpg", &build_jpeg_with_metadata());
        let meta = extract_image_metadata(&path);
        let _ = std::fs::remove_file(&path);

        let get = |label: &str| {
            meta.facts
                .iter()
                .find(|(l, _)| *l == label)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(get("Camera"), Some("TestMake TestCam 3000"), "facts: {:?}", meta.facts);
        assert_eq!(get("Aperture"), Some("f/3.2"), "facts: {:?}", meta.facts);
        assert_eq!(get("Shutter"), Some("1/160 s"), "facts: {:?}", meta.facts);
        assert_eq!(get("Focal length"), Some("50 mm"), "facts: {:?}", meta.facts);
        assert_eq!(get("Flash"), Some("fired"), "facts: {:?}", meta.facts);
        assert_eq!(get("Taken"), Some("2025-11-30 13:46:58"), "facts: {:?}", meta.facts);
        assert_eq!(meta.keywords, vec!["cancun", "wedding"]);
        assert!(meta.generation_params.is_none());
    }

    /// PNG text chunks must surface as generation parameters.
    #[test]
    fn png_parameters_roundtrip() {
        let path = write_temp("params.png", &build_png_with_parameters());
        let meta = extract_image_metadata(&path);
        let _ = std::fs::remove_file(&path);

        assert_eq!(
            meta.generation_params.as_deref(),
            Some("masterpiece, 1girl, sunset beach")
        );
    }

    /// A metadata-less image must produce an empty result and no prompt block.
    #[test]
    fn bare_image_yields_empty_metadata() {
        let img = image::DynamicImage::new_rgb8(8, 8);
        let mut jpeg = std::io::Cursor::new(Vec::new());
        img.write_to(&mut jpeg, image::ImageFormat::Jpeg).unwrap();
        let path = write_temp("bare.jpg", &jpeg.into_inner());
        let meta = extract_image_metadata(&path);
        let _ = std::fs::remove_file(&path);

        assert!(meta.is_empty(), "expected empty, got: {:?}", meta);
        assert_eq!(format_metadata_block(&meta), None);
    }
}
