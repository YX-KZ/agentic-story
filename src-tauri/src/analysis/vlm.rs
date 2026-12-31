//! VLM (Vision Language Model) HTTP client for image description generation.
//!
//! Sends images to llama-server (loaded with a VLM + mmproj) via the
//! OpenAI-compatible `/v1/chat/completions` endpoint with base64-encoded images.

use std::error::Error as StdError;
use std::io::Cursor;
use std::path::Path;

use base64::Engine;

/// Maximum dimension (width or height) for images sent to the VLM.
/// Larger images are downscaled to fit, preserving aspect ratio.
/// 1024px keeps vision token count safely within context window limits
/// while preserving enough detail for accurate descriptions.
/// (1536px caused connection resets on some VLMs — too many vision tokens.)
const VLM_MAX_DIMENSION: u32 = 1024;

/// Default VLM prompt for image analysis.
pub const DEFAULT_VLM_PROMPT: &str = r#"Analyze this image and provide these sections in this order — DESCRIPTION, then TEXT only when the image contains readable text, then TAGS — and nothing else:

DESCRIPTION:
Write up to about 120 words, fewer when the image is simple. Plain text
only — no markdown, no asterisks, no bullet points, no headings.

Write densely, like a precise caption: every phrase names something you
can see, and each detail is said once. State everything as fact — never
hedge with "seems", "appears", "suggests", "suggesting", "indicating",
"possibly", or "likely". Describe only what is present; never mention
what is absent, hidden, or not visible. No mood or atmosphere words.

First decide whether the image has a subject: a person, a small group,
an animal, or an object the photo is clearly about — usually large,
central, or in sharp focus. Many photos have none: a crowd at an event,
people seen from a distance or walking away from the camera, a street,
a room, a landscape.

Open with ONE sentence that gives these facts in this order, using these
exact words, and simply leaves out any part you cannot see clearly —
never write "unknown", and never fall back on "facing the camera",
"looking at the camera" or "neutral expression" when you are not sure:
1. framing, by where the frame cuts the subject: extreme close-up (part
   of the face), close-up (the face fills the frame), head-and-shoulders
   shot, waist-up shot (cut at the waist or hips), full-body shot (the
   whole figure in frame — standing, sitting or kneeling), or wide shot
   (the subject small in a large scene);
2. the subject — or, for a photo with no subject, the scene as a whole
   (where it is, what is happening, roughly how many people);
3. which way the subject's chest points: facing the camera only when the
   chest points at the lens; facing away whenever the back is toward
   the lens, even when the head is turned toward the camera; facing left
   or facing right when the chest points at that edge of the photo;
4. where the eyes point: looking at the camera only when the eyes meet
   the lens; otherwise looking left, looking right, looking up, looking
   down, or looking away — and "eyes closed" whenever the eyes are
   closed;
5. their expression, only when it is not neutral;
6. their pose or action;
7. where they are.
Left and right always mean the viewer's left and right: toward the left
or right edge of the photo.
Shape examples only — never copy their words: A close-up of a woman
facing right, eyes closed, smiling, kneeling on the floor of a grocery
aisle. A full-body shot of a man facing away, looking left, walking down
a corridor. A wide shot of a crowded night market under string lights.

Second sentence: the subject's clothing and accessories, then hair style
and color. Name each person once; refer back with "he", "she", or
"they". With a small group, give the two or three most prominent people
one such sentence each and sum up the rest in one sentence (how many,
what they wear, what they are doing); when several people share a pose,
gaze, or action, say it once for all of them. For a photo with no
subject, describe people only as part of the scene — never single out
individuals or invent a main subject.

Then cover, once each, in as few sentences as possible: the background
and setting; the time of day and lighting style (golden hour, overcast
daylight, neon night, soft studio light, harsh flash, candlelight); the
camera angle when it is not eye level (low angle, high angle, overhead).

Never start a sentence with "The image", "The photo", "The scene",
"The setting is", "The lighting is", or "The camera is". Name the medium
only when the image is not an ordinary photograph (3D render, anime,
comic, painting, sketch, screenshot) — never write that a photo is a
photograph or realistic.

TEXT:
Include this section only when there is readable text anywhere in the
image: a sign, screen, poster, label, document, book, packaging,
clothing print, tattoo, graffiti — any writing at all. Only transcribe
text you can actually read: if it is too small, blurry, or distant to
make out, do not guess and do not mention it. Transcribe all readable
text completely — never truncate or summarize. Write one sentence per
surface that carries text, listing everything on that surface as
quoted phrases and joining wrapped lines into one phrase, like:
The text on the screen says "EXAMPLE HEADING", "EXAMPLE BUTTON",
and "EXAMPLE LABEL". The text on the sign says "EXAMPLE SIGN TEXT".
Those two sentences show the format only — never copy their words.
Put the transcription only here, not in the DESCRIPTION. If the image
contains no readable text, skip this section entirely.

TAGS:
List 15-25 comma-separated tags in danbooru/booru style, lowercase,
spaces in multi-word tags (e.g. dark hair, warm lighting). Cover:
subject, hair, clothing, pose, action, expression, setting, time of
day, lighting, framing, art style. Tag only what is in the image —
never tag an absence. End your output after the tag list."#;

/// GBNF grammar for the VLM answer: the exact layout `format::parse_vlm_output`
/// reads (DESCRIPTION, optional TEXT, TAGS) with the tag list bounded to
/// 5-25 entries, so a tag-list repetition loop cannot be generated at all.
/// Descriptions and transcriptions are free text (any non-empty lines).
pub const SIDECAR_GRAMMAR: &str = r#"root ::= "DESCRIPTION:\n" body "\n\n" textsec? "TAGS:\n" tags "\n"?
body ::= line ("\n" line)*
line ::= [^\n]+
textsec ::= "TEXT:\n" body "\n\n"
tags ::= tag (", " tag){4,24}
tag ::= [^,\n]{1,40}
"#;

/// The sentinel strings used as the TEXT-section format examples in
/// `DEFAULT_VLM_PROMPT`. Small models sometimes copy prompt examples into
/// their output verbatim — observed live: a blurry TV earned the example
/// transcription word-for-word. The parser (`format::clean_text_section`)
/// strips any transcription line containing one of these, so a parroted
/// example can never reach a sidecar. Keep each sentinel unsplit on a single
/// line of the prompt above; `prompt_contains_text_sentinels` guards that.
pub const TEXT_EXAMPLE_SENTINELS: &[&str] = &[
    "EXAMPLE HEADING",
    "EXAMPLE BUTTON",
    "EXAMPLE LABEL",
    "EXAMPLE SIGN TEXT",
];

/// The prompt image analysis sends: the `vlm.prompt` override from
/// `userdata/models.yml` when set, else [`DEFAULT_VLM_PROMPT`].
pub fn analysis_prompt() -> String {
    crate::fs::resolve_models()
        .vlm
        .prompt
        .unwrap_or_else(|| DEFAULT_VLM_PROMPT.to_string())
}

/// Section headings a custom prompt doesn't mention. `format::parse_vlm_output`
/// needs the model to answer with `DESCRIPTION:` (and `TAGS:` for tags); a
/// prompt that never asks for them yields sidecars with no tags and a
/// description that is the whole raw reply.
pub fn missing_prompt_sections(prompt: &str) -> Vec<&'static str> {
    let upper = prompt.to_uppercase();
    ["DESCRIPTION:", "TAGS:"]
        .into_iter()
        .filter(|section| !upper.contains(section))
        .collect()
}

/// Start of the error `prepare_image` returns for a file the shared decoder
/// rejects (corrupt, truncated, unsupported). The pipeline matches it with
/// [`is_undecodable_error`] to skip the file instead of retrying.
pub const UNDECODABLE_PREFIX: &str = "Can't decode";

pub fn is_undecodable_error(err: &str) -> bool {
    err.starts_with(UNDECODABLE_PREFIX)
}

/// Decode an image upright under the shared limits — the one decoder every
/// analysis path uses (`crate::media::decode`), so CLIP and the VLM see the
/// same pixels and a pathological file fails the same way in both.
fn decode_oriented(raw_data: &[u8]) -> Result<image::DynamicImage, image::ImageError> {
    crate::media::decode::decode_oriented_bytes(raw_data)
}

/// Analyze a single image using a VLM via llama-server.
///
/// The llama-server must already be running with a VLM model + mmproj loaded.
/// Read an image and turn it into the JPEG the VLM receives: decoded upright
/// under the shared limits, shrunk to fit [`VLM_MAX_DIMENSION`] (Lanczos3),
/// re-encoded at quality 95. Returns `(jpeg_bytes, original_size)`.
///
/// Always re-encodes for llama-server compatibility: its vision handler only
/// takes JPEG and PNG reliably (WebP, GIF, BMP, TIFF cause "Failed to load
/// image"), and re-encoding normalizes progressive JPEGs and strips EXIF. An
/// undecodable file is NOT sent: llama-server can't read it either (it answers
/// 400 "Failed to load image"), so it fails here with an [`UNDECODABLE_PREFIX`]
/// error the pipeline recognises and skips for good.
///
/// The per-pixel work (decode, resize, encode) runs inside the `image`
/// crates, which Cargo.toml compiles optimized even in dev builds — keep the
/// calls non-generic (`JpegEncoder::encode` on a raw buffer, not the generic
/// `encode_image`) so no pixel loop is instantiated in this debug crate.
pub fn prepare_image(image_path: &Path) -> Result<(Vec<u8>, usize), String> {
    let _crumb = crate::fs::breadcrumb::begin("decode", image_path);
    let raw_data = std::fs::read(image_path)
        .map_err(|e| format!("Failed to read image {}: {}", image_path.display(), e))?;
    let raw_data_len = raw_data.len();

    let img = match decode_oriented(&raw_data) {
        Ok(img) => img,
        Err(e) => {
            return Err(format!(
                "{UNDECODABLE_PREFIX} {}: {}",
                image_path.display(),
                e
            ));
        }
    };

    let (w, h) = (img.width(), img.height());
    let img = if w > VLM_MAX_DIMENSION || h > VLM_MAX_DIMENSION {
        let resized = img.resize(
            VLM_MAX_DIMENSION,
            VLM_MAX_DIMENSION,
            image::imageops::FilterType::Lanczos3,
        );
        log::info!(
            "Resized {} from {}x{} to {}x{} for VLM",
            image_path.display(), w, h, resized.width(), resized.height()
        );
        resized
    } else {
        log::info!("Image {} is {}x{}, no resize needed", image_path.display(), w, h);
        img
    };

    // Quality 95 is visually near-lossless — fine text and details survive.
    // PNG would be truly lossless but produces ~5-10x larger payloads for
    // photographic content, which causes llama-server connection resets.
    let rgb = img.to_rgb8();
    let mut buf = Cursor::new(Vec::new());
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 95);
    encoder
        .encode(rgb.as_raw(), rgb.width(), rgb.height(), image::ExtendedColorType::Rgb8)
        .map_err(|e| format!("Failed to encode image as JPEG: {}", e))?;
    Ok((buf.into_inner(), raw_data_len))
}

pub async fn analyze_image(
    client: &reqwest::Client,
    image_path: &Path,
    port: u16,
    prompt: Option<&str>,
) -> Result<String, String> {
    let (image_data, raw_data_len) = prepare_image(image_path)?;

    let mime = "image/jpeg";
    let b64 = base64::engine::general_purpose::STANDARD.encode(&image_data);

    let data_url = format!("data:{};base64,{}", mime, b64);
    let configured;
    let prompt_text = match prompt {
        Some(prompt) => prompt,
        None => {
            configured = analysis_prompt();
            configured.as_str()
        }
    };

    // Build multimodal chat completion request
    let request = serde_json::json!({
        "model": "vlm",
        "messages": [{
            "role": "user",
            "content": [
                {
                    "type": "image_url",
                    "image_url": { "url": data_url }
                },
                {
                    "type": "text",
                    "text": prompt_text
                }
            ]
        }],
        // Tuned 2026-10-04 on Gemma 4 E4B (Q5_K_M, 560 image tokens) against
        // 12 real photos: low temperature keeps descriptions literal (Google's
        // recommended 1.0 hedged and invented more), and llama.cpp's other
        // samplers stay at their defaults (top_k 40, top_p 0.95, min_p 0.05).
        "temperature": 0.3,
        // A ~150-word description + TEXT + tags is ~300 tokens; a busy screen
        // transcription can double that. The grammar below makes a runaway
        // tag list impossible, so this cap is only a safety net.
        "max_tokens": 800,
        // Analysis never thinks: reasoning measured at 2× the time and broke
        // the section layout when its budget ran out.
        "chat_template_kwargs": { "enable_thinking": false },
        "stream": false
    });
    // Bound the output to the sidecar layout the parser reads — and the tag
    // list to 5-25 entries — whenever the prompt asks for that layout. Small
    // VLMs otherwise loop on the tag list until the token cap (observed: 9 of
    // 17 sidecars on Qwen3-VL-4B; 0 of 132 runs with the grammar). A custom
    // models.yml prompt that never asks for DESCRIPTION/TAGS is left free.
    let mut request = request;
    if missing_prompt_sections(prompt_text).is_empty() {
        request["grammar"] = serde_json::Value::String(SIDECAR_GRAMMAR.to_string());
    }

    let base_url = format!("http://127.0.0.1:{}", port);
    let url = format!("{}/v1/chat/completions", base_url);
    let json_body = serde_json::to_vec(&request)
        .map_err(|e| format!("Failed to serialize VLM request: {}", e))?;
    let json_body_kb = json_body.len() / 1024;
    let b64_len = b64.len();
    log::info!(
        "[VLM] {} — raw {}KB, resized JPEG {}KB, base64 {}KB, JSON body {}KB",
        image_path.file_name().unwrap_or_default().to_string_lossy(),
        raw_data_len / 1024,
        image_data.len() / 1024,
        b64_len / 1024,
        json_body_kb,
    );

    // Health check before sending — is the server alive?
    match client.get(format!("{}/health", base_url)).send().await {
        Ok(resp) => {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            log::info!("[VLM] Pre-request health: {} {}", status, body);
        }
        Err(e) => {
            log::error!("[VLM] Pre-request health FAILED: {}", e);
        }
    }

    log::info!("[VLM] Sending POST to {} ...", url);
    let response = client
        .post(&url)
        .header("Content-Type", "application/json")
        .body(json_body)
        .send()
        .await
        .map_err(|e| {
            let kind = if e.is_timeout() { "timeout" }
                else if e.is_connect() { "connection refused" }
                else if e.is_body() { "body encoding error" }
                else { "send error" };
            let mut root = String::new();
            let mut source: Option<&dyn StdError> = e.source();
            while let Some(s) = source {
                root = format!("{}", s);
                source = s.source();
            }
            let root_msg = if root.is_empty() { String::new() } else { format!(" root: {}", root) };
            format!(
                "VLM request failed for {} ({}): {}{} — body was {}KB",
                image_path.display(), kind, e, root_msg, json_body_kb
            )
        })?;

    log::info!("[VLM] Response status: {}", response.status());

    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        let err = format!(
            "VLM HTTP {} for {}: {}",
            status,
            image_path.display(),
            if text.len() > 500 { &text[..500] } else { &text }
        );
        log::error!("{}", err);
        return Err(err);
    }

    let body_text = response
        .text()
        .await
        .map_err(|e| format!("Failed to read VLM response body: {}", e))?;

    log::info!("VLM response ({} bytes): {}", body_text.len(), if body_text.len() > 300 { &body_text[..300] } else { &body_text });

    let body: serde_json::Value = serde_json::from_str(&body_text)
        .map_err(|e| format!("Failed to parse VLM JSON: {} — raw: {}", e, if body_text.len() > 200 { &body_text[..200] } else { &body_text }))?;

    // Extract content from OpenAI-compatible response
    let content = body["choices"][0]["message"]["content"]
        .as_str()
        .map(|s| s.to_string())
        .ok_or_else(|| format!("No content in VLM response — body: {}", if body_text.len() > 300 { &body_text[..300] } else { &body_text }))?;

    log::info!("VLM extracted {} chars for {}", content.len(), image_path.display());
    Ok(content)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The grammar's layout must stay what the parser reads: a grammar-shaped
    /// answer parses into description, transcription and tags.
    #[test]
    fn grammar_shaped_output_parses() {
        assert!(SIDECAR_GRAMMAR.contains("\"DESCRIPTION:\\n\""));
        assert!(SIDECAR_GRAMMAR.contains("\"TEXT:\\n\""));
        assert!(SIDECAR_GRAMMAR.contains("\"TAGS:\\n\""));
        assert!(SIDECAR_GRAMMAR.contains("{4,24}"), "tag list bound changed");
        let answer = "DESCRIPTION:\nA man in a blue shirt looks at the camera.\n\nTEXT:\nThe text on the mug says \"HELLO\".\n\nTAGS:\nman, blue shirt, looking at camera, mug, indoor\n";
        let (description, tags, text) = super::super::format::parse_vlm_output(answer);
        assert_eq!(description, "A man in a blue shirt looks at the camera.");
        assert_eq!(text.as_deref(), Some("The text on the mug says \"HELLO\"."));
        assert_eq!(tags.len(), 5);
    }

    /// The default prompt is the one tuned on real photos (2026-10-04) with
    /// the ordered retrieval sentence (2026-10-18): no stock "art style"
    /// sentence, an explicit no-subject rule, a fixed-order opening sentence
    /// with controlled framing / facing / gaze words, viewer's left and right.
    #[test]
    fn default_prompt_is_the_tuned_one() {
        assert!(DEFAULT_VLM_PROMPT.contains("First decide whether the image has a subject"));
        assert!(DEFAULT_VLM_PROMPT.contains("never write that a photo is a"));
        assert!(!DEFAULT_VLM_PROMPT.contains("The art style:"));
        assert!(DEFAULT_VLM_PROMPT.contains("Open with ONE sentence"));
        assert!(DEFAULT_VLM_PROMPT.contains("Left and right always mean the viewer's left and right"));
        for word in ["close-up", "head-and-shoulders", "waist-up", "full-body shot", "wide shot", "facing away", "looking at the camera", "eyes closed"] {
            assert!(DEFAULT_VLM_PROMPT.contains(word), "retrieval vocabulary lost: {word}");
        }
        // "unknown" appears once, in the instruction never to write it; the
        // template defaults are named only in the rule against them.
        assert!(DEFAULT_VLM_PROMPT.contains("never write \"unknown\""));
        assert_eq!(DEFAULT_VLM_PROMPT.matches("unknown").count(), 1, "an 'unknown' filler crept into the prompt");
        assert!(DEFAULT_VLM_PROMPT.contains("never fall back on \"facing the camera\""));
    }

    #[test]
    fn default_prompt_asks_for_every_parsed_section() {
        assert!(missing_prompt_sections(DEFAULT_VLM_PROMPT).is_empty());
        assert_eq!(missing_prompt_sections("Describe this image."), ["DESCRIPTION:", "TAGS:"]);
        assert_eq!(missing_prompt_sections("description: then Tags:"), Vec::<&str>::new());
    }

    /// The parser's parrot filter only works while the prompt's format
    /// examples use exactly these sentinel strings (each on one unwrapped
    /// line). Rewording the prompt examples requires updating the sentinels.
    #[test]
    fn prompt_contains_text_sentinels() {
        for sentinel in TEXT_EXAMPLE_SENTINELS {
            assert!(
                DEFAULT_VLM_PROMPT.contains(sentinel),
                "sentinel {:?} missing from DEFAULT_VLM_PROMPT (split across lines?)",
                sentinel
            );
        }
    }
}
