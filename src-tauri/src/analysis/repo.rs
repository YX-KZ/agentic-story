//! Browse a Hugging Face model repo and work out what is in it.
//!
//! A GGUF repo is not a flat list of interchangeable downloads. `unsloth`'s
//! Gemma 4 repos — the shape this was built against — each contain:
//!
//! * 21–23 chat quants, from ~4 GB to ~35 GB;
//! * exactly three projectors named `mmproj-{BF16,F16,F32}.gguf`, with **no
//!   model name in the filename at all**;
//! * a speculative-decoding head published twice — `MTP/mtp-<model>-Q8_0.gguf`
//!   and a top-level `mtp-<model>.gguf` that is the *same bytes* (identical
//!   `lfs.oid`);
//! * and, on the larger models, multi-part shards
//!   (`BF16/…-00001-of-00002.gguf`).
//!
//! Listing that raw would show one model four times, a projector nobody can
//! identify, and two halves of a 61 GB download as separate entries. So this
//! module folds shards into single entries, drops oid duplicates, sorts files
//! into roles, and derives a short label per entry.
//!
//! Roles come from filenames here, because the tree API returns names and
//! sizes only. That is a hint, not the verdict: [`classify_remote`] reads the
//! first bytes of a candidate over an HTTP range request and runs the exact
//! same [`crate::llm::gguf::classify`] used on local files. Two kilobytes is
//! enough — every key it needs sits before the multi-megabyte token array.

use std::cmp::Reverse;
use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::fs::model_registry::resolve_models;
use crate::llm::gguf::{self, GgufIdentity, GgufRole};
use crate::llm::hardware::Accelerator;
use crate::transparency::{Category, Severity, TransparencyEmitter, TransparencyLogEntry};
use tauri::AppHandle;

fn log_metadata(app: Option<&AppHandle>, category: Category, url: &str, message: String) {
    if let Some(app) = app {
        let severity = if category == Category::Network { Severity::Info } else { Severity::Safe };
        let _ = app.emit_transparency_log(
            TransparencyLogEntry::new(category, severity, "model_metadata", message)
                .with_details(serde_json::json!({ "url": url })),
        );
    }
}

/// Bytes to request when classifying a remote GGUF.
///
/// Measured across 13 real files, every classification key landed within
/// 1,876 bytes; 16 KB is generous cover for an unusually long header without
/// being a meaningful download.
const HEADER_PROBE_BYTES: u64 = 16 * 1024;

/// One file in a repo.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RepoFile {
    /// Repo-relative path, e.g. `BF16/gemma-4-31B-it-BF16-00001-of-00002.gguf`.
    pub path: String,
    pub url: String,
    pub size_bytes: u64,
    /// SHA-256 from `lfs.oid`, when the entry is LFS-backed.
    pub sha256: Option<String>,
}

/// One downloadable thing. A sharded model is a single entry with several
/// files — the player is choosing a model, not a part.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RepoEntry {
    /// Short label distinguishing it from its siblings, e.g. `Q4_K_M`.
    pub label: String,
    /// Files to fetch, ordered. `files[0]` is what `--model` points at;
    /// llama.cpp loads the remaining shards itself.
    pub files: Vec<RepoFile>,
    pub total_bytes: u64,
    /// Role inferred from the filename. Confirm with [`classify_remote`]
    /// before acting on it for anything that matters.
    pub role: GgufRole,
}

impl RepoEntry {
    /// The file `--model` should point at.
    pub fn primary(&self) -> &RepoFile {
        &self.files[0]
    }

    pub fn is_sharded(&self) -> bool {
        self.files.len() > 1
    }
}

/// What a repo offers, sorted into roles.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RepoListing {
    pub repo: String,
    /// Chat models, smallest first.
    pub chat: Vec<RepoEntry>,
    /// Vision projectors, smallest first.
    pub projectors: Vec<RepoEntry>,
    /// Speculative-decoding heads, smallest first.
    pub drafts: Vec<RepoEntry>,
}

// ─── Hugging Face tree API ───────────────────────────────────────────────

#[derive(Debug, Deserialize)]
struct TreeEntry {
    #[serde(rename = "type")]
    kind: String,
    path: String,
    #[serde(default)]
    size: Option<u64>,
    #[serde(default)]
    lfs: Option<TreeLfs>,
}

#[derive(Debug, Deserialize)]
struct TreeLfs {
    #[serde(default)]
    oid: Option<String>,
    #[serde(default)]
    size: Option<u64>,
}

/// Normalize whatever the registry or a user wrote into `org/repo`.
///
/// Accepts a bare `org/repo`, a full repo URL, or a URL pointing at one file
/// inside the repo — the last being what a story's `_llm_url` looks like.
pub fn derive_repo_id(input: &str) -> Option<String> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }

    let path = match url::Url::parse(trimmed) {
        Ok(parsed) => {
            if parsed.host_str()? != "huggingface.co" {
                return None;
            }
            parsed.path().trim_matches('/').to_string()
        }
        // Not a URL: treat as an already-bare `org/repo`.
        Err(_) => trimmed.to_string(),
    };

    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    if segments.len() < 2 {
        return None;
    }
    // Everything from `/resolve/...`, `/blob/...`, `/tree/...` onwards is a
    // path inside the repo, not part of its id.
    Some(format!("{}/{}", segments[0], segments[1]))
}

fn tree_api_url(repo: &str) -> String {
    format!("https://huggingface.co/api/models/{repo}/tree/main?recursive=1")
}

fn resolve_url(repo: &str, path: &str) -> String {
    format!("https://huggingface.co/{repo}/resolve/main/{path}")
}

/// Attach the configured HF token, and only ever to huggingface.co.
fn with_hf_auth(request: reqwest::RequestBuilder, url: &str) -> reqwest::RequestBuilder {
    if super::download::is_huggingface_url(url) {
        if let Some(token) = resolve_models().hf_token {
            return request.header("Authorization", format!("Bearer {token}"));
        }
    }
    request
}

// ─── Shards, duplicates, labels ──────────────────────────────────────────

/// Split `name-00001-of-00003.gguf` into its group stem and part number.
///
/// Returns `None` for an ordinary single-file model.
pub(super) fn parse_shard(path: &str) -> Option<(String, u32)> {
    let stem = path.strip_suffix(".gguf")?;
    // …-NNNNN-of-NNNNN
    let (head, total) = stem.rsplit_once("-of-")?;
    if total.is_empty() || !total.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let (group, index) = head.rsplit_once('-')?;
    if index.is_empty() || !index.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some((format!("{group}.gguf"), index.parse().ok()?))
}

/// Role guess from a path, pending header confirmation.
fn role_from_path(path: &str) -> GgufRole {
    let lower = path.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    // Not a model: an importance matrix used when quantizing. unsloth ships
    // one beside the real files, and at ~10 MB it would otherwise sort to the
    // top of the list as the cheapest thing that "fits".
    if name.contains("imatrix") {
        return GgufRole::Other;
    }
    if name.contains("mmproj") {
        return GgufRole::Projector;
    }
    // Directory placement counts: unsloth files its heads under `MTP/`.
    if name.starts_with("mtp-")
        || name.contains("-mtp-")
        || name.contains("eagle")
        || name.contains("draft")
        || lower.starts_with("mtp/")
    {
        return GgufRole::Draft;
    }
    GgufRole::Chat
}

/// Longest common prefix of a set of strings, cut at the last `-` or `.` so a
/// label never starts mid-token.
fn common_prefix(values: &[String]) -> String {
    let Some(first) = values.first() else {
        return String::new();
    };
    if values.len() < 2 {
        return String::new();
    }
    let mut end = first.len();
    for other in &values[1..] {
        let shared = first
            .as_bytes()
            .iter()
            .zip(other.as_bytes())
            .take_while(|(a, b)| a == b)
            .count();
        end = end.min(shared);
    }
    let prefix = &first[..end];
    match prefix.rfind(['-', '.', '_']) {
        Some(cut) => prefix[..=cut].to_string(),
        None => String::new(),
    }
}

/// Filename stem a label should be derived from: no directory, no `.gguf`,
/// and no `-00001-of-00002` shard suffix (which names a part, not a model).
fn label_stem(path: &str) -> String {
    let grouped = parse_shard(path)
        .map(|(group, _)| group)
        .unwrap_or_else(|| path.to_string());
    grouped
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .trim_end_matches(".gguf")
        .to_string()
}

/// Derive a short label for each entry by removing what they all share.
///
/// Vendor-agnostic on purpose: stripping the common prefix turns
/// `gemma-4-12b-it-Q4_K_M` into `Q4_K_M` and `gemma-4-12b-it-UD-Q4_K_XL` into
/// `UD-Q4_K_XL` without a hand-maintained table of quant names — which would
/// need updating every time a vendor invents a new one.
fn assign_labels(entries: &mut [RepoEntry], stems: &[String]) {
    let prefix = common_prefix(stems);

    for (entry, stem) in entries.iter_mut().zip(stems) {
        let trimmed = stem
            .strip_prefix(&prefix)
            .unwrap_or(stem)
            .trim_start_matches(['-', '.', '_']);
        // A stem that IS the shared prefix has nothing left to distinguish it
        // (`mtp-<model>.gguf` beside `mtp-<model>-F16.gguf`); its own name is
        // more use than an empty chip.
        entry.label = if trimmed.is_empty() {
            stem.clone()
        } else {
            trimmed.to_string()
        };
        if entry.is_sharded() {
            entry.label = format!("{} ({} parts)", entry.label, entry.files.len());
        }
    }
}

/// Fold a repo's file list into role-bucketed entries.
///
/// Exposed separately from the network call so the grouping rules can be
/// tested against a captured tree response.
fn build_listing(repo: &str, files: Vec<RepoFile>) -> RepoListing {
    // Group shards. A single-file model is a group of one.
    let mut groups: HashMap<String, Vec<RepoFile>> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    for file in files {
        let key = match parse_shard(&file.path) {
            Some((group, _)) => group,
            None => file.path.clone(),
        };
        if !groups.contains_key(&key) {
            order.push(key.clone());
        }
        groups.entry(key).or_default().push(file);
    }

    let mut entries: Vec<RepoEntry> = Vec::new();
    for key in order {
        let mut files = groups.remove(&key).unwrap_or_default();
        // Shards must download in order; part 1 is what --model receives.
        files.sort_by_key(|file| parse_shard(&file.path).map(|(_, n)| n).unwrap_or(0));
        let total_bytes = files.iter().map(|f| f.size_bytes).sum();
        entries.push(RepoEntry {
            label: String::new(),
            role: role_from_path(&key),
            files,
            total_bytes,
        });
    }

    // Drop republished duplicates: unsloth ships one head as both
    // `MTP/mtp-<model>-Q8_0.gguf` and top-level `mtp-<model>.gguf`, byte for
    // byte. Keep the shorter path — the tidier name, and the one matching what
    // already sits in models/ — but label it from the LONGER name, which is
    // the one carrying the quant token.
    let mut stems: Vec<String> = entries
        .iter()
        .map(|entry| label_stem(&entry.primary().path))
        .collect();
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut keep = vec![true; entries.len()];
    for index in 0..entries.len() {
        let Some(oid) = entries[index].primary().sha256.clone() else {
            continue;
        };
        match seen.get(&oid).copied() {
            Some(previous) => {
                let (winner, loser) =
                    if entries[index].primary().path.len() < entries[previous].primary().path.len()
                    {
                        (index, previous)
                    } else {
                        (previous, index)
                    };
                if stems[loser].len() > stems[winner].len() {
                    stems[winner] = stems[loser].clone();
                }
                keep[loser] = false;
                seen.insert(oid, winner);
            }
            None => {
                seen.insert(oid, index);
            }
        }
    }

    let mut surviving: Vec<(RepoEntry, String)> = entries
        .into_iter()
        .zip(stems)
        .zip(keep)
        .filter_map(|((entry, stem), keep)| keep.then_some((entry, stem)))
        .collect();
    surviving.sort_by_key(|(entry, _)| entry.total_bytes);

    let mut listing = RepoListing {
        repo: repo.to_string(),
        chat: Vec::new(),
        projectors: Vec::new(),
        drafts: Vec::new(),
    };
    let (mut chat_stems, mut projector_stems, mut draft_stems) = (vec![], vec![], vec![]);
    for (entry, stem) in surviving {
        match entry.role {
            GgufRole::Chat => {
                listing.chat.push(entry);
                chat_stems.push(stem);
            }
            GgufRole::Projector => {
                listing.projectors.push(entry);
                projector_stems.push(stem);
            }
            GgufRole::Draft => {
                listing.drafts.push(entry);
                draft_stems.push(stem);
            }
            // Not a model: dropped rather than shown. See GgufRole::Other.
            GgufRole::Other => {}
        }
    }
    assign_labels(&mut listing.chat, &chat_stems);
    assign_labels(&mut listing.projectors, &projector_stems);
    assign_labels(&mut listing.drafts, &draft_stems);
    listing
}

/// Fetch and interpret a repo's GGUF listing.
pub async fn enumerate_repo_ggufs(
    client: &reqwest::Client,
    repo_or_url: &str,
) -> Result<RepoListing, String> {
    Ok(enumerate_repo_ggufs_cached(client, repo_or_url, None).await?.0)
}

/// As [`enumerate_repo_ggufs`], reporting where the listing came from.
///
/// A fresh cache entry answers without touching the network; a network fetch
/// refreshes the cache; a failed fetch falls back to whatever is cached
/// however old. One Play press used to cost two full tree fetches (preflight's
/// repo resolution, then the dialog's browse) — now the second is a local
/// read, and a repo browsed yesterday still resolves offline.
pub async fn enumerate_repo_ggufs_cached(
    client: &reqwest::Client,
    repo_or_url: &str,
    app: Option<&AppHandle>,
) -> Result<(RepoListing, crate::analysis::model_meta_cache::CacheStatus), String> {
    use crate::analysis::model_meta_cache::{self, CacheStatus};

    let repo = derive_repo_id(repo_or_url)
        .ok_or_else(|| format!("Not a Hugging Face repo: {repo_or_url}"))?;

    let cached = model_meta_cache::cached_tree(&repo);
    if let Some((files, true)) = &cached {
        log_metadata(app, Category::DiskRead, &tree_api_url(&repo),
            format!("Read cached model list for {repo}; no network request"));
        return Ok((build_listing(&repo, files.clone()), CacheStatus::Hit));
    }

    match fetch_repo_files(client, &repo, app).await {
        Ok(files) => {
            model_meta_cache::store_tree(&repo, &files);
            Ok((build_listing(&repo, files), CacheStatus::Network))
        }
        Err(error) => match cached {
            // Expired but real: a day-old ladder still names real files, and
            // answering beats failing the launch on a flaky connection. (A
            // fresh entry already returned above.)
            Some((files, _)) => {
                log_metadata(app, Category::DiskRead, &tree_api_url(&repo),
                    format!("Read older cached model list for {repo} after the Hugging Face request failed"));
                Ok((build_listing(&repo, files), CacheStatus::Stale))
            }
            None => Err(error),
        },
    }
}

async fn fetch_repo_files(
    client: &reqwest::Client,
    repo: &str,
    app: Option<&AppHandle>,
) -> Result<Vec<RepoFile>, String> {
    let url = tree_api_url(repo);
    log_metadata(app, Category::Network, &url,
        format!("Reaching out to Hugging Face for the model list for {repo}; the service can see your IP address"));

    let response = with_hf_auth(client.get(&url), &url)
        .send()
        .await
        .map_err(|e| format!("Could not reach Hugging Face: {e}"))?;

    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err(format!(
            "{repo} is private or gated — add an hf_token to userdata/models.yml"
        ));
    }
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err(format!("No such Hugging Face repo: {repo}"));
    }
    if !status.is_success() {
        return Err(format!("Hugging Face returned {status} for {repo}"));
    }

    let entries: Vec<TreeEntry> = response
        .json()
        .await
        .map_err(|e| format!("Could not read the repo listing: {e}"))?;
    log_metadata(app, Category::Network, &url,
        format!("Reached out to Hugging Face and downloaded model-list data for {repo}"));

    let files: Vec<RepoFile> = entries
        .into_iter()
        .filter(|entry| entry.kind == "file" && entry.path.to_ascii_lowercase().ends_with(".gguf"))
        .map(|entry| {
            let lfs = entry.lfs.unwrap_or(TreeLfs {
                oid: None,
                size: None,
            });
            RepoFile {
                url: resolve_url(repo, &entry.path),
                size_bytes: lfs.size.or(entry.size).unwrap_or(0),
                sha256: lfs.oid,
                path: entry.path,
            }
        })
        .collect();

    if files.is_empty() {
        return Err(format!("{repo} contains no .gguf files"));
    }

    Ok(files)
}

/// Read a remote GGUF's identity from its first bytes.
///
/// The whole point of keeping the classifier's parser tolerant of truncation:
/// a 16 KB range request against a 35 GB file is enough to say what it is, so
/// the filename heuristic never has to be trusted for a decision that costs
/// someone a multi-gigabyte download.
pub async fn classify_remote(
    client: &reqwest::Client,
    url: &str,
) -> Result<GgufIdentity, String> {
    let response = with_hf_auth(client.get(url), url)
        .header("Range", format!("bytes=0-{}", HEADER_PROBE_BYTES - 1))
        .send()
        .await
        .map_err(|e| format!("Header request failed: {e}"))?;

    if !response.status().is_success() {
        return Err(format!("Header request returned {}", response.status()));
    }

    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Could not read header bytes: {e}"))?;

    gguf::read_identity_from_header(&bytes)
}

// ─── Choosing what to download ───────────────────────────────────────────

/// Why an option is not offered up front.
///
/// A repo lists twenty-odd near-identical names and most of them are wrong
/// for any given machine. Hiding them is only defensible if the app can say
/// *why* — a hidden row with a stated reason is information; a hidden row
/// with no reason is the app deciding for you.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HiddenReason {
    /// The engine could not read this model on a previous attempt.
    WontLoadHere,
    /// Needs far more memory than this machine has.
    FarTooLarge,
    /// Over the budget, but not by a wide margin.
    MayNotFit,
    /// Full-precision weights: double the size and bandwidth of an 8-bit
    /// build for no difference anyone would hear in dialogue.
    NoBetterThanSmaller,
    /// A pre-K-quant format. A modern quantization of the same size is
    /// measurably better, so these only cost you quality.
    OlderFormat,
    /// Two or three bits per weight. No longer emitted (2026-11-17): the
    /// fact is carried by `ChatModelOption::heavily_compressed` as a visible
    /// label instead, because on a minimum-spec machine a 3-bit quant is
    /// the recommended one. The variant stays so the wire enum is additive.
    HeavilyCompressed,
}

/// A chat model offered for download, with whether it will run here.
#[derive(Debug, Clone, Serialize)]
pub struct ChatModelOption {
    pub label: String,
    /// Rough bits per weight parsed from the label (`Q5_K_M` → 5,
    /// `MXFP4_MOE` → 4) — the plain-English quality axis the UI leads with.
    pub bits_per_weight: Option<u32>,
    /// Repo-relative path of the file `--model` would point at.
    pub path: String,
    pub url: String,
    pub sha256: Option<String>,
    pub total_bytes: u64,
    pub file_count: u32,
    pub fit: crate::llm::fit::FitEstimate,
    /// Already present under `models/` — nothing to download.
    pub installed: bool,
    /// The single row worth pre-selecting.
    pub recommended: bool,
    /// The exact file the story's author used, when the story named one.
    pub authored: bool,
    /// `None` when the row is shown by default.
    pub hidden_reason: Option<HiddenReason>,
    /// Three bits per weight or fewer. A label, not a hiding reason: such a
    /// quant can be the recommended one on a machine where nothing wider
    /// fits, and the player should see both facts at once.
    pub heavily_compressed: bool,
}

/// At or below this many bits per weight a row carries the "Heavily
/// compressed" label.
const HEAVILY_COMPRESSED_MAX_BITS: u32 = 3;

/// Legacy quantization formats, superseded by the K-quants.
///
/// `Q4_0` and friends predate the K-quant work; at the same file size a
/// `Q4_K_M` is simply a better model, so offering the old ones invites
/// someone to spend the same gigabytes on less.
fn is_legacy_quant(label: &str) -> bool {
    const LEGACY: &[&str] = &["Q4_0", "Q4_1", "Q5_0", "Q5_1"];
    label
        .to_ascii_uppercase()
        .split('-')
        .any(|token| LEGACY.contains(&token))
}

/// Keep one option per bit-depth, dropping the near-duplicates.
///
/// A repo publishes the same model at four or five variants of each width —
/// `Q5_K_S`, `Q5_K_M`, `UD-Q5_K_XL` — within a few hundred megabytes of each
/// other. Listing all of them asks the player to arbitrate a distinction they
/// have no way to judge and which barely exists at the same file size. One
/// row per width, holding the best variant for this machine, turns twenty-odd
/// rows into six or seven real choices.
///
/// Authored and installed quants always survive, even when another variant
/// of their width wins. A smaller download must not hide a file already here.
fn collapse_to_one_per_tier(
    mut options: Vec<ChatModelOption>,
    accelerator: Accelerator,
) -> Vec<ChatModelOption> {
    let mut best_by_tier: HashMap<u32, usize> = HashMap::new();
    let mut keep = vec![false; options.len()];

    for (index, option) in options.iter().enumerate() {
        if option.authored || option.installed {
            keep[index] = true;
            continue;
        }
        let Some(bits) = bits_per_weight(&option.label) else {
            // Nothing to group it with; showing it beats silently dropping it.
            keep[index] = true;
            continue;
        };
        match best_by_tier.get(&bits).copied() {
            Some(current) => {
                let challenger = variant_rank(&option.label, accelerator);
                let incumbent = variant_rank(&options[current].label, accelerator);
                // Tie on family: the one with the better verdict here, then
                // the larger file — more of its tensors kept at a higher
                // precision (an `_XL` over an `_M`), at a few hundred MiB.
                let better = (challenger, verdict_rank(option.fit.verdict), Reverse(option.total_bytes))
                    < (
                        incumbent,
                        verdict_rank(options[current].fit.verdict),
                        Reverse(options[current].total_bytes),
                    );
                if better {
                    keep[current] = false;
                    keep[index] = true;
                    best_by_tier.insert(bits, index);
                }
            }
            None => {
                keep[index] = true;
                best_by_tier.insert(bits, index);
            }
        }
    }

    let mut kept = Vec::new();
    for (index, option) in options.drain(..).enumerate() {
        if keep[index] {
            kept.push(option);
        }
    }
    kept
}

/// How good a verdict is for choosing between two files of the same width:
/// on the card beats a comfortable spill beats a tight one.
fn verdict_rank(verdict: crate::llm::fit::FitVerdict) -> u8 {
    use crate::llm::fit::FitVerdict;
    match verdict {
        FitVerdict::Fits => 0,
        FitVerdict::FitsSpill => 1,
        FitVerdict::Tight | FitVerdict::TightSpill => 2,
        FitVerdict::Unknown => 3,
        FitVerdict::WontFit => 4,
    }
}

/// Decide whether an option is offered up front, and why not.
///
/// Order matters: the most decisive reason wins, so someone reading the
/// hidden list sees the real objection rather than an incidental one.
fn hidden_reason_for(
    option: &ChatModelOption,
    history: crate::llm::history::HistoryVerdict,
) -> Option<HiddenReason> {
    use crate::llm::fit::FitVerdict;
    use crate::llm::history::HistoryVerdict;

    // The author's own choice is always visible, whatever else is true of it:
    // the player is entitled to see what the story was written against.
    if option.authored {
        return None;
    }

    if history == HistoryVerdict::Unsupported {
        return Some(HiddenReason::WontLoadHere);
    }
    match option.fit.verdict {
        FitVerdict::WontFit => {
            // "Far" means no plausible correction — a smaller context or
            // fewer slots would not close a gap this wide. A refusal for
            // RAM (the card's share fits, the spilled part does not) is
            // judged against the RAM budget, not the card's.
            let fit = &option.fit;
            let ram_bound = fit.host_bytes > 0
                && fit.host_budget_bytes > 0
                && fit.device_bytes <= fit.budget_bytes;
            let (need, budget) = if ram_bound {
                (
                    fit.host_bytes + crate::llm::fit::SPILL_SERVER_OVERHEAD_BYTES,
                    fit.host_budget_bytes,
                )
            } else {
                (fit.required_bytes, fit.budget_bytes.max(1))
            };
            if need as f64 > budget as f64 * 1.25 {
                return Some(HiddenReason::FarTooLarge);
            }
            return Some(HiddenReason::MayNotFit);
        }
        FitVerdict::Tight | FitVerdict::TightSpill => return Some(HiddenReason::MayNotFit),
        _ => {}
    }

    match bits_per_weight(&option.label) {
        Some(bits) if bits > MAX_RECOMMENDED_BITS => Some(HiddenReason::NoBetterThanSmaller),
        _ if is_legacy_quant(&option.label) => Some(HiddenReason::OlderFormat),
        _ => None,
    }
}

/// A repo id turned into something worth showing a player.
///
/// `unsloth/Qwen3.8-27B-GGUF` is an address; "Unsloth — Qwen3.8 27B" is a
/// name. The `-GGUF` suffix is a file-format marker that means nothing to
/// someone choosing a model.
pub fn display_name_for_repo(repo: &str) -> String {
    let (org, name) = match repo.split_once('/') {
        Some((org, name)) => (org, name),
        None => ("", repo),
    };
    let name = name
        .trim_end_matches("-GGUF")
        .trim_end_matches("-gguf")
        .replace('-', " ");
    if org.is_empty() {
        return name;
    }
    let mut org_title = org.to_string();
    if let Some(first) = org_title.get_mut(0..1) {
        first.make_ascii_uppercase();
    }
    format!("{org_title} — {name}")
}

/// Everything the model browser needs for one repo.
#[derive(Debug, Clone, Serialize)]
pub struct ChatModelBrowse {
    pub repo: String,
    /// Human-readable form of `repo`, e.g. "Unsloth — Qwen3.8 27B".
    pub display_name: String,
    pub budget: crate::llm::hardware::MemoryBudget,
    /// Slot topology the fit verdicts assume, so the UI can say so.
    pub n_parallel: u32,
    pub per_slot_ctx: u32,
    /// Where the listing came from — `stale` means the network failed and an
    /// expired cache entry answered; sizes are real but may miss new quants.
    pub cache_status: crate::analysis::model_meta_cache::CacheStatus,
    pub options: Vec<ChatModelOption>,
    /// Vision projector on offer, when the repo ships one.
    pub projector: Option<CompanionOption>,
    /// Speculative-decoding head on offer, when the repo ships one.
    pub draft: Option<CompanionOption>,
    /// The family's smaller sibling, browsed in turn, when no size of this
    /// repo is recommendable on this machine and the sibling has a pick
    /// (`browse_chat_models_with_fallback`). The selector leads with it and
    /// keeps this repo's sizes behind an expansion. `None` otherwise.
    pub fallback: Option<Box<ChatModelBrowse>>,
}

/// An optional extra that rides along with a chat model.
#[derive(Debug, Clone, Serialize)]
pub struct CompanionOption {
    pub label: String,
    pub path: String,
    pub url: String,
    pub sha256: Option<String>,
    pub total_bytes: u64,
    /// Filename it lands under in `models/`, disambiguated where needed.
    pub destination: String,
    pub installed: bool,
    /// Download it with the model unless the player says otherwise
    /// ([`draft_recommended`]). Always false for a projector.
    pub recommended: bool,
}

/// Whether the MTP head should come down with the model by default: on an
/// NVIDIA GPU, when the launcher will actually load it. `will_load` is that
/// second half — speculation is on and the head pairs with this model.
fn draft_recommended(kind: crate::llm::hardware::BudgetKind, will_load: bool) -> bool {
    use crate::llm::hardware::BudgetKind;
    will_load && matches!(kind, BudgetKind::NvidiaDedicated | BudgetKind::NvidiaUnified)
}

/// Pick the companion to offer: the smallest, which is all the app needs.
///
/// Precision barely matters for either kind. A projector's output is consumed
/// by the model's own vision path, and a draft head's guesses are verified
/// token-for-token by the real model — a lower-precision head is accepted
/// slightly less often, never *wrong*. So the smallest download wins.
fn smallest(entries: &[RepoEntry]) -> Option<&RepoEntry> {
    entries.iter().min_by_key(|entry| entry.total_bytes)
}

/// Filename a repo file should land under in `models/`.
///
/// Projectors need rewriting: unsloth ships every one of them as
/// `mmproj-F16.gguf` regardless of model, so downloading two families' vision
/// extensions would have the second overwrite the first. Naming the model in
/// the destination keeps them apart — the same convention the registry's own
/// `analysis/mmproj-gemma-4-E4B-it-F16.gguf` already follows.
pub fn destination_filename(repo: &str, entry: &RepoEntry) -> String {
    let name = entry
        .primary()
        .path
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .to_string();
    if entry.role != GgufRole::Projector {
        return name;
    }
    let model = repo
        .rsplit('/')
        .next()
        .unwrap_or(repo)
        .trim_end_matches("-GGUF")
        .trim_end_matches("-gguf");
    match name.strip_prefix("mmproj-") {
        // Already carries a model name (`mmproj-gemma-4-E4B-it-F16.gguf`).
        Some(rest) if rest.contains(model) => name,
        Some(rest) => format!("mmproj-{model}-{rest}"),
        None => name,
    }
}

fn installed_path(models_dir: &std::path::Path, filename: &str) -> Option<std::path::PathBuf> {
    let direct = models_dir.join(filename);
    if direct.exists() {
        return Some(direct);
    }
    // The analysis folder holds the registry's own VLM pair.
    let nested = models_dir.join("analysis").join(filename);
    nested.exists().then_some(nested)
}

fn companion_from(
    repo: &str,
    entries: &[RepoEntry],
    models_dir: &std::path::Path,
) -> Option<CompanionOption> {
    let entry = smallest(entries)?;
    let destination = destination_filename(repo, entry);
    Some(CompanionOption {
        label: entry.label.clone(),
        path: entry.primary().path.clone(),
        url: entry.primary().url.clone(),
        sha256: entry.primary().sha256.clone(),
        total_bytes: entry.total_bytes,
        installed: installed_path(models_dir, &destination).is_some(),
        destination,
        recommended: false,
    })
}

/// Bits per weight implied by a quant label, e.g. `Q4_K_M` → 4,
/// `UD-IQ3_XXS` → 3, `BF16` → 16.
///
/// Only the leading number is needed; the K/S/M/XL variants differ in how
/// they distribute precision, not in roughly how much of it there is.
/// Also works on a full GGUF filename, since the quant tokens survive the
/// split — which is how preflight compares a local file against the story's
/// reference quant.
pub(crate) fn bits_per_weight(label: &str) -> Option<u32> {
    let upper = label.to_ascii_uppercase();
    for token in upper.split(['-', '_', '.', ' ']) {
        let digits = token
            .trim_start_matches(['Q', 'I', 'F', 'B'])
            .chars()
            .take_while(char::is_ascii_digit)
            .collect::<String>();
        if digits.is_empty() {
            continue;
        }
        if token.starts_with('Q') || token.starts_with("IQ") || token.starts_with('F')
            || token.starts_with("BF")
        {
            return digits.parse().ok();
        }
    }
    // Microscaling FP formats carry their width after the FP: MXFP4, NVFP4.
    for token in upper.split(['-', '_', '.', ' ']) {
        if let Some(rest) = token
            .strip_prefix("MXFP")
            .or_else(|| token.strip_prefix("NVFP"))
            .or_else(|| token.strip_prefix("FP"))
        {
            if let Ok(bits) = rest.parse() {
                return Some(bits);
            }
        }
    }
    None
}

// ═══════════════════════════════════════════════════════════════════════
// QUANT RANKING TABLE — deliberately malleable, and expected to change.
//
// Everything from here through `PREFERRED_BITS` is heuristic, not physics:
// which format decodes well on which backend moves with every llama.cpp
// release (new kernels), and every new GPU generation (Blackwell made FP4
// native; Metal grew MXFP4 kernels for gpt-oss). When `LLAMA_VERSION` bumps
// or a new accelerator class ships, re-read this table against current
// benchmarks and the local run history before trusting it.
// ═══════════════════════════════════════════════════════════════════════

/// The quantization family a label belongs to.
///
/// Bit width alone does not decide quality or speed — how the bits are laid
/// out matters as much, and differs by backend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum QuantFamily {
    /// Unsloth Dynamic over a K-quant core: per-layer analysis picks a
    /// format for each tensor, upcasting the ones that matter. Best quality
    /// at a given size, and the gap widens the lower the bit width goes.
    UnslothDynamic,
    /// K-quants: hierarchical super-blocks, mixed precision within a tensor.
    /// The dependable choice on every backend.
    KQuant,
    /// Microscaling FP4 (MXFP4/NVFP4): shared-scale floating point with
    /// native kernels on every major backend (CUDA, Metal, Vulkan, CPU —
    /// added for gpt-oss). Q4-class quality at slightly smaller files;
    /// verified working in this project's own Metal run history.
    Microscaling,
    /// I-quants: a codebook, decoded through a lookup table. Excellent
    /// quality per byte, but the lookups punish Metal in particular — and a
    /// `UD-IQ*` file keeps that decode cost, so it classifies here, not as
    /// UnslothDynamic.
    IQuant,
    /// Pre-K-quant formats. A K-quant of the same size is simply better.
    Legacy,
    /// Unquantized weights.
    FullPrecision,
    Unknown,
}

fn quant_family(label: &str) -> QuantFamily {
    let upper = label.to_ascii_uppercase();
    if upper
        .split(['-', '_'])
        .any(|t| t == "MXFP4" || t == "NVFP4" || t == "FP4")
    {
        return QuantFamily::Microscaling;
    }
    // The token AFTER a UD- prefix decides: UD calibration doesn't change
    // how the bits decode, so UD-IQ pays IQ's Metal penalty all the same.
    if let Some(at) = upper.find("UD-") {
        return if upper[at + 3..].starts_with("IQ") {
            QuantFamily::IQuant
        } else {
            QuantFamily::UnslothDynamic
        };
    }
    if is_legacy_quant(label) {
        return QuantFamily::Legacy;
    }
    if upper.split(['-', '_']).any(|t| t.starts_with("IQ")) {
        return QuantFamily::IQuant;
    }
    if upper.contains("_K") || upper.split('-').any(|t| t.starts_with('Q')) {
        return QuantFamily::KQuant;
    }
    if upper.contains("F16") || upper.contains("BF16") || upper.contains("F32") {
        return QuantFamily::FullPrecision;
    }
    QuantFamily::Unknown
}

/// Preference order within one bit-depth tier, lower is better.
///
/// Two things decide it. Quality per byte: Unsloth's dynamic quants upcast
/// the layers that matter and beat a plain K-quant of the same size, and both
/// beat the legacy formats that predate K-quants. And decode cost, which is
/// where the backend enters: i-quants read through a codebook, and Metal is
/// markedly worse at that than CUDA is — roughly twice the relative penalty
/// (see [`Accelerator`]). So an i-quant is a reasonable pick on an NVIDIA
/// card and a poor one on a Mac, at identical file size.
fn variant_rank(label: &str, accelerator: Accelerator) -> u8 {
    match quant_family(label) {
        QuantFamily::UnslothDynamic => 0,
        QuantFamily::KQuant => 1,
        // Native kernels everywhere and slightly smaller files; on Metal it
        // decisively beats an i-quant of the same width (and has carried a
        // story here), on CUDA it's a wash — ranked just behind K.
        QuantFamily::Microscaling => 2,
        QuantFamily::IQuant => match accelerator {
            // Lookup-table decode is cheap enough here to judge on quality.
            Accelerator::Cuda | Accelerator::Rocm => 3,
            // On Metal and CPU the same file runs materially slower.
            Accelerator::Metal | Accelerator::Cpu => 5,
        },
        QuantFamily::Legacy => 6,
        QuantFamily::FullPrecision => 7,
        QuantFamily::Unknown => 4,
    }
}

/// Above this width a row is hidden as no better than a smaller one:
/// full-precision weights double the size and bandwidth of an 8-bit build
/// for no difference anyone would hear in dialogue. Installed ones can still
/// be recommended, since the player already has them.
const MAX_RECOMMENDED_BITS: u32 = 8;

/// The widest quant a download recommendation reaches for. `Q8_0` is listed
/// but never picked: systematic evaluation of llama.cpp's formats finds it
/// and `Q6_K` "close to baseline quality" with Q8 costing a third more
/// memory bandwidth for a fraction of a percent (arXiv:2601.14277). Below
/// six the pick is simply the widest that fits — the best experience the
/// machine can hold (decided 2026-11-17).
const MAX_PICK_BITS: u32 = 6;

/// Below this width nothing is ever recommended. Three bits is the floor the
/// minimum-spec machine (8 GB card, 32 GB RAM) plays the 26B at; two-bit and
/// `IQ2` files stay listed for a player who knows what they are doing.
const MIN_PICK_BITS: u32 = 3;

/// Build the browse view for a repo: every chat quant with a fit verdict, one
/// marked recommended, plus the optional extras.
///
/// Suitable installed quants win first; otherwise the widest quant up to six
/// bits that fits the card, else the widest that spills comfortably. Known
/// load failures and anything under three bits are never recommended.
pub async fn browse_chat_models(
    client: &reqwest::Client,
    repo_or_url: &str,
    n_parallel: u32,
    per_slot_ctx: u32,
    app: Option<&AppHandle>,
) -> Result<ChatModelBrowse, String> {
    browse_chat_models_for(client, repo_or_url, n_parallel, per_slot_ctx, None, app).await
}

/// As [`browse_chat_models`], but marking which file a story's author used so
/// it can be shown even when it would otherwise be hidden.
pub async fn browse_chat_models_for(
    client: &reqwest::Client,
    repo_or_url: &str,
    n_parallel: u32,
    per_slot_ctx: u32,
    authored_file: Option<&str>,
    app: Option<&AppHandle>,
) -> Result<ChatModelBrowse, String> {
    let (listing, cache_status) = enumerate_repo_ggufs_cached(client, repo_or_url, app).await?;
    let budget = crate::llm::hardware::memory_budget();
    let models_dir = crate::fs::get_paths().models.clone();

    // One header read for the family, not one per quant: every quant in a repo
    // shares an architecture, so they share a KV cost. Twenty-odd range
    // requests would buy nothing.
    let geometry = match listing.chat.first() {
        Some(entry) => remote_geometry(client, &entry.primary().url, app).await,
        None => None,
    };
    let kv_bytes_per_slot = geometry
        .as_ref()
        .map(|g| g.kv_cache_bytes(per_slot_ctx, crate::llm::LLAMA_BATCH_SIZE));
    let moe = geometry.as_ref().is_some_and(|g| g.is_moe());
    let block_count = geometry.as_ref().map(|g| g.block_count);
    let settings = crate::fs::get_settings();
    let layers_pinned = settings.llm.gpu_layers >= 0;
    // The draft head the launcher will pair, when the repo ships one and
    // speculation is on for this backend: it loads beside every quant.
    let draft = match (&geometry, smallest(&listing.drafts)) {
        (Some(base), Some(head)) if settings.llm.speculative_decoding.enabled() => {
            remote_draft_fit(client, base, head, app).await
        }
        _ => None,
    };

    // What this machine has already proved about these models outranks any
    // estimate — see `crate::llm::history`.
    let backend = budget.history_backend();
    // Real allocations from OTHER models tighten the estimates for these
    // (never-run) ones — Failed/Unsupported entries never feed this band.
    let band = crate::llm::history::size_band(&backend, budget.kind.is_dedicated());
    let mut histories = HashMap::new();

    let options: Vec<ChatModelOption> = listing
        .chat
        .iter()
        .map(|entry| {
            let destination = destination_filename(&listing.repo, entry);
            let filename = entry
                .primary()
                .path
                .rsplit('/')
                .next()
                .unwrap_or_default()
                .to_string();
            let history = crate::llm::history::selection_verdict_for(
                &filename,
                entry.total_bytes,
                &backend,
                n_parallel,
                per_slot_ctx,
            );
            histories.insert(entry.primary().path.clone(), history);
            let fit = crate::llm::fit::assess(
                &crate::llm::fit::FitInputs {
                    weights_bytes: entry.total_bytes,
                    kv_bytes_per_slot,
                    per_slot_ctx,
                    n_parallel,
                    budget: &budget,
                    moe,
                    // Every quant in the repo shares the header's parameter
                    // counts; each one's own size scales them to bytes.
                    split: geometry
                        .as_ref()
                        .and_then(|g| g.estimated_split(entry.total_bytes)),
                    layers_pinned,
                    block_count,
                    draft,
                },
                history,
                &band,
            );
            let mut option = ChatModelOption {
                label: entry.label.clone(),
                bits_per_weight: bits_per_weight(&entry.label),
                path: entry.primary().path.clone(),
                url: entry.primary().url.clone(),
                sha256: entry.primary().sha256.clone(),
                total_bytes: entry.total_bytes,
                file_count: entry.files.len() as u32,
                fit,
                installed: installed_path(&models_dir, &destination).is_some(),
                recommended: false,
                authored: authored_file
                    .map(|authored| authored.eq_ignore_ascii_case(&filename))
                    .unwrap_or(false),
                hidden_reason: None,
                heavily_compressed: bits_per_weight(&entry.label)
                    .is_some_and(|bits| bits <= HEAVILY_COMPRESSED_MAX_BITS),
            };
            option.hidden_reason = hidden_reason_for(&option, history);
            option
        })
        .collect();

    let accelerator = budget.kind.accelerator();
    let mut options = collapse_to_one_per_tier(options, accelerator);
    if let Some(index) = recommended_option_index(&options, &histories) {
        options[index].recommended = true;
    }

    let draft_option = companion_from(&listing.repo, &listing.drafts, &models_dir).map(|head| {
        CompanionOption { recommended: draft_recommended(budget.kind, draft.is_some()), ..head }
    });

    Ok(ChatModelBrowse {
        display_name: display_name_for_repo(&listing.repo),
        repo: listing.repo.clone(),
        budget,
        n_parallel,
        per_slot_ctx,
        cache_status,
        options,
        projector: companion_from(&listing.repo, &listing.projectors, &models_dir),
        draft: draft_option,
        fallback: None,
    })
}

/// How many siblings down a request may walk. The table is two deep today;
/// the cap only guards against a cycle ever being written into it.
const MAX_SIBLING_HOPS: usize = 4;

/// As [`browse_chat_models_for`], and when nothing in the repo is
/// recommendable here (nothing fits the card, nothing spills comfortably),
/// walk the family's smaller siblings (`model_registry::SMALL_SIBLING`)
/// until one has a pick; it rides along as `fallback`. The requested ladder
/// is returned as-is either way — the player can still see and choose from
/// it. A sibling that cannot be browsed (offline, unknown) ends the walk;
/// the requested ladder then stands alone, as before.
pub async fn browse_chat_models_with_fallback(
    client: &reqwest::Client,
    repo_or_url: &str,
    n_parallel: u32,
    per_slot_ctx: u32,
    authored_file: Option<&str>,
    app: Option<&AppHandle>,
) -> Result<ChatModelBrowse, String> {
    let mut browse =
        browse_chat_models_for(client, repo_or_url, n_parallel, per_slot_ctx, authored_file, app)
            .await?;
    if browse.options.iter().any(|option| option.recommended) {
        return Ok(browse);
    }
    let mut repo = browse.repo.clone();
    for _ in 0..MAX_SIBLING_HOPS {
        let Some(sibling) = crate::fs::model_registry::small_sibling(&repo) else {
            break;
        };
        let Ok(candidate) =
            browse_chat_models_for(client, sibling, n_parallel, per_slot_ctx, None, app).await
        else {
            break;
        };
        repo = candidate.repo.clone();
        if candidate.options.iter().any(|option| option.recommended) {
            browse.fallback = Some(Box::new(candidate));
            break;
        }
    }
    Ok(browse)
}

/// The one row to play: the fallback's recommendation when a sibling stood
/// in, else this repo's own. `None` when nothing is recommendable anywhere.
pub fn pick(browse: &ChatModelBrowse) -> Option<&ChatModelOption> {
    fn recommended(browse: &ChatModelBrowse) -> Option<&ChatModelOption> {
        browse.options.iter().find(|option| option.recommended)
    }
    match browse.fallback.as_deref() {
        Some(fallback) => recommended(fallback),
        None => recommended(browse),
    }
}

fn recommended_option_index(
    options: &[ChatModelOption],
    histories: &HashMap<String, crate::llm::history::HistoryVerdict>,
) -> Option<usize> {
    use crate::llm::history::HistoryVerdict;

    use crate::llm::fit::FitVerdict;

    let bits = |option: &ChatModelOption| bits_per_weight(&option.label);
    let eligible = |option: &ChatModelOption| {
        !bits(option).is_some_and(|bits| bits < MIN_PICK_BITS)
            && option.hidden_reason != Some(HiddenReason::WontLoadHere)
            && !matches!(histories.get(&option.path),
                Some(HistoryVerdict::Refuted | HistoryVerdict::Unsupported))
    };
    // Files the player already has win: they are here and known to work.
    // Proven loads first, then the one that runs best on this machine, then
    // the widest at or under the pick cap, then the larger file. Estimates
    // alone cannot veto an installed model.
    let installed = options
        .iter()
        .enumerate()
        .filter(|(_, option)| option.installed && eligible(option))
        .min_by_key(|(_, option)| {
            (
                !matches!(histories.get(&option.path), Some(HistoryVerdict::Proven { .. })),
                verdict_rank(option.fit.verdict),
                bits(option).is_some_and(|bits| bits > MAX_PICK_BITS),
                Reverse(bits(option).unwrap_or(0)),
                Reverse(option.total_bytes),
            )
        })
        .map(|(index, _)| index);

    // Otherwise the widest quant up to the pick cap with the wanted verdict
    // — the best experience this machine can hold — and within a width the
    // larger file (more tensors kept at a higher precision).
    let widest_where = |wanted: &dyn Fn(&ChatModelOption) -> bool| {
        options
            .iter()
            .enumerate()
            .filter(|(_, option)| eligible(option) && wanted(option))
            .filter(|(_, option)| bits(option).is_some_and(|bits| bits <= MAX_PICK_BITS))
            .max_by_key(|(_, option)| (bits(option), option.total_bytes))
            .map(|(index, _)| index)
    };
    let widest_with =
        |wanted: FitVerdict| widest_where(&|option| option.fit.verdict == wanted);
    // The same line the screens use to show a spill as fitting
    // (`fit::LIGHT_SPILL_MAX_FRACTION`).
    let light_spill = |option: &ChatModelOption| option.fit.is_light_spill();

    installed
        .or_else(|| widest_with(FitVerdict::Fits))
        // Nothing sits entirely on the graphics card. The widest quant that
        // keeps most of itself there comes next: it plays nearly as fast,
        // where a wider one with half its experts in RAM does not.
        .or_else(|| widest_where(&light_spill))
        // No light spill either (a small card): the widest quant whose
        // experts run from system RAM comfortably.
        .or_else(|| widest_with(FitVerdict::FitsSpill))
    // Nothing comfortable: no recommendation. The caller falls back to the
    // family's smaller sibling (`browse_chat_models_with_fallback`) or
    // shows the ladder without a pick.
}

/// The bytes a repo's draft head adds to every load, or `None` when it does
/// not pair with the model: the launcher would not load it then
/// ([`gguf::draft_pairs_with`], whose architecture and width checks these
/// are). The header read is cached by URL like the model's own.
async fn remote_draft_fit(
    client: &reqwest::Client,
    base: &gguf::GgufKvGeometry,
    head: &RepoEntry,
    app: Option<&AppHandle>,
) -> Option<crate::llm::fit::DraftFit> {
    let geometry = remote_geometry(client, &head.primary().url, app).await?;
    if !remote_draft_pairs(&geometry, base) {
        return None;
    }
    Some(crate::llm::fit::DraftFit::from_file_bytes(head.total_bytes))
}

fn remote_draft_pairs(head: &gguf::GgufKvGeometry, base: &gguf::GgufKvGeometry) -> bool {
    gguf::base_architecture(&head.architecture) == base.architecture
        && head.embedding_length_out != 0
        && head.embedding_length_out == base.embedding_length
}

/// Read a remote model's geometry from its header, or `None` if the header
/// could not be read — in which case fit verdicts stay honest about not
/// knowing.
async fn remote_geometry(
    client: &reqwest::Client,
    url: &str,
    app: Option<&AppHandle>,
) -> Option<gguf::GgufKvGeometry> {
    // A published file's header never changes, so its geometry is cached by
    // URL forever — after the first probe this is a local read, including
    // offline.
    if let Some(geometry) = crate::analysis::model_meta_cache::cached_geometry(url) {
        log_metadata(app, Category::DiskRead, url,
            format!("Read cached model header for {url}; no network request"));
        return Some(geometry);
    }
    log_metadata(app, Category::Network, url,
        format!("Reaching out to Hugging Face for model header data for {url}; the service can see your IP address"));
    let response = with_hf_auth(client.get(url), url)
        .header("Range", format!("bytes=0-{}", HEADER_PROBE_BYTES - 1))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let bytes = response.bytes().await.ok()?;
    log_metadata(app, Category::Network, url,
        format!("Reached out to Hugging Face and downloaded {} bytes of model header data for {url}", bytes.len()));
    let geometry = gguf::read_kv_geometry_from_header(&bytes).ok()?;
    crate::analysis::model_meta_cache::store_geometry(url, &geometry);
    Some(geometry)
}

/// Builders other modules' tests use to stage a browse without the network.
#[cfg(test)]
pub(crate) mod test_support {
    use super::*;
    use crate::llm::fit::{FitBasis, FitEstimate, FitVerdict};

    pub(crate) fn option(repo: &str, label: &str, verdict: FitVerdict, total_bytes: u64) -> ChatModelOption {
        let path = format!("model-{label}.gguf");
        ChatModelOption {
            label: label.to_string(),
            bits_per_weight: bits_per_weight(label),
            url: resolve_url(repo, &path),
            path,
            sha256: None,
            total_bytes,
            file_count: 1,
            fit: FitEstimate {
                verdict,
                basis: FitBasis::Estimated,
                weights_bytes: total_bytes,
                kv_bytes: 0,
                overhead_bytes: 0,
                required_bytes: total_bytes,
                budget_bytes: 20_000_000_000,
                n_parallel: 7,
                per_slot_ctx: 8192,
                device_bytes: total_bytes,
                host_bytes: 0,
                spill_fraction: 0.0,
                host_budget_bytes: 0,
                cpu_layers: 0,
                light_spill: false,
            },
            installed: false,
            recommended: false,
            authored: false,
            hidden_reason: None,
            heavily_compressed: bits_per_weight(label)
                .is_some_and(|bits| bits <= HEAVILY_COMPRESSED_MAX_BITS),
        }
    }

    pub(crate) fn browse(repo: &str, options: Vec<ChatModelOption>) -> ChatModelBrowse {
        ChatModelBrowse {
            repo: repo.to_string(),
            display_name: display_name_for_repo(repo),
            budget: crate::llm::hardware::MemoryBudget::unknown(),
            n_parallel: 7,
            per_slot_ctx: 8192,
            cache_status: crate::analysis::model_meta_cache::CacheStatus::Hit,
            options,
            projector: None,
            draft: None,
            fallback: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str, size_bytes: u64, oid: Option<&str>) -> RepoFile {
        RepoFile {
            url: resolve_url("unsloth/test-GGUF", path),
            path: path.to_string(),
            size_bytes,
            sha256: oid.map(str::to_string),
        }
    }

    // ── Repo id normalization ────────────────────────────────────────────

    #[test]
    fn repo_id_comes_from_bare_ids_repo_urls_and_file_urls() {
        let expected = Some("unsloth/gemma-4-12b-it-GGUF".to_string());
        assert_eq!(derive_repo_id("unsloth/gemma-4-12b-it-GGUF"), expected);
        assert_eq!(
            derive_repo_id("https://huggingface.co/unsloth/gemma-4-12b-it-GGUF"),
            expected
        );
        // A story's _llm_url points at one file inside the repo.
        assert_eq!(
            derive_repo_id(
                "https://huggingface.co/unsloth/gemma-4-12b-it-GGUF/resolve/main/gemma-4-12b-it-Q4_K_M.gguf"
            ),
            expected
        );
        assert_eq!(
            derive_repo_id("https://huggingface.co/unsloth/gemma-4-12b-it-GGUF/tree/main/MTP"),
            expected
        );
    }

    #[test]
    fn non_huggingface_and_malformed_inputs_have_no_repo_id() {
        assert_eq!(derive_repo_id("https://civitai.com/models/123"), None);
        assert_eq!(derive_repo_id("unsloth"), None);
        assert_eq!(derive_repo_id(""), None);
    }

    // ── Shards ───────────────────────────────────────────────────────────

    #[test]
    fn shard_names_split_into_group_and_part() {
        assert_eq!(
            parse_shard("BF16/gemma-4-31B-it-BF16-00001-of-00002.gguf"),
            Some(("BF16/gemma-4-31B-it-BF16.gguf".to_string(), 1))
        );
        assert_eq!(parse_shard("gemma-4-12b-it-Q4_K_M.gguf"), None);
        assert_eq!(parse_shard("weird-of-name.gguf"), None);
    }

    /// The 31B repo's BF16 is two files totalling 61 GB. Listing them
    /// separately would offer a 50 GB download that cannot load on its own.
    #[test]
    fn shards_collapse_into_one_entry_in_part_order() {
        let listing = build_listing(
            "unsloth/gemma-4-31B-it-GGUF",
            vec![
                // Deliberately out of order.
                file("BF16/m-BF16-00002-of-00002.gguf", 11_460_000_000, Some("b")),
                file("BF16/m-BF16-00001-of-00002.gguf", 49_950_000_000, Some("a")),
                file("m-Q4_K_M.gguf", 18_320_000_000, Some("c")),
            ],
        );

        assert_eq!(listing.chat.len(), 2, "two models, not three files");
        let sharded = listing
            .chat
            .iter()
            .find(|entry| entry.is_sharded())
            .expect("BF16 entry");
        assert_eq!(sharded.files.len(), 2);
        assert_eq!(sharded.total_bytes, 61_410_000_000);
        assert!(
            sharded.primary().path.contains("00001-of-00002"),
            "--model must point at part 1, got {}",
            sharded.primary().path
        );
        // The label names the model, not the part.
        assert_eq!(sharded.label, "BF16 (2 parts)");
    }

    // ── Duplicates ───────────────────────────────────────────────────────

    /// unsloth publishes the same head twice with identical bytes.
    #[test]
    fn identical_oids_are_listed_once_under_the_shorter_name() {
        let listing = build_listing(
            "unsloth/gemma-4-12b-it-GGUF",
            vec![
                file("MTP/mtp-gemma-4-12b-it-Q8_0.gguf", 470_000_000, Some("dup")),
                file("mtp-gemma-4-12b-it.gguf", 470_000_000, Some("dup")),
                file("MTP/mtp-gemma-4-12b-it-F16.gguf", 860_000_000, Some("f16")),
            ],
        );

        assert_eq!(listing.drafts.len(), 2);
        let survivor = listing
            .drafts
            .iter()
            .find(|entry| entry.total_bytes == 470_000_000)
            .expect("deduped head");
        // Downloads the tidy top-level name...
        assert_eq!(survivor.primary().path, "mtp-gemma-4-12b-it.gguf");
        // ...but takes its label from the dropped twin, which is the only one
        // of the pair whose name says which quant it is.
        assert_eq!(survivor.label, "Q8_0");
        assert_eq!(
            listing.drafts.iter().map(|e| e.label.as_str()).collect::<Vec<_>>(),
            vec!["Q8_0", "F16"]
        );
    }

    #[test]
    fn files_without_an_oid_are_never_treated_as_duplicates() {
        let listing = build_listing(
            "x/y",
            vec![file("a-Q4_K_M.gguf", 100, None), file("a-Q8_0.gguf", 200, None)],
        );
        assert_eq!(listing.chat.len(), 2);
    }

    // ── Roles and labels ─────────────────────────────────────────────────

    /// The real 12B repo shape, trimmed. Projector filenames carry no model
    /// name, so only their `mmproj` token identifies them here.
    #[test]
    fn a_real_repo_shape_sorts_into_roles_with_short_labels() {
        let listing = build_listing(
            "unsloth/gemma-4-12b-it-GGUF",
            vec![
                file("gemma-4-12b-it-Q4_K_M.gguf", 7_120_000_000, Some("1")),
                file("gemma-4-12b-it-Q8_0.gguf", 12_670_000_000, Some("2")),
                file("gemma-4-12b-it-UD-Q4_K_XL.gguf", 7_370_000_000, Some("3")),
                file("mmproj-F16.gguf", 180_000_000, Some("4")),
                file("mmproj-BF16.gguf", 180_000_001, Some("5")),
                file("mtp-gemma-4-12b-it.gguf", 470_000_000, Some("6")),
            ],
        );

        let labels: Vec<&str> = listing.chat.iter().map(|e| e.label.as_str()).collect();
        assert_eq!(labels, vec!["Q4_K_M", "UD-Q4_K_XL", "Q8_0"]);

        let projectors: Vec<&str> = listing.projectors.iter().map(|e| e.label.as_str()).collect();
        assert_eq!(projectors, vec!["F16", "BF16"]);

        assert_eq!(listing.drafts.len(), 1);
        // Sole entry of its kind: nothing to strip, so it keeps its full stem.
        assert_eq!(listing.drafts[0].label, "mtp-gemma-4-12b-it");
    }

    #[test]
    fn entries_are_ordered_smallest_first() {
        let listing = build_listing(
            "x/y",
            vec![
                file("m-Q8_0.gguf", 300, Some("a")),
                file("m-Q4_K_M.gguf", 100, Some("b")),
                file("m-Q6_K.gguf", 200, Some("c")),
            ],
        );
        let sizes: Vec<u64> = listing.chat.iter().map(|e| e.total_bytes).collect();
        assert_eq!(sizes, vec![100, 200, 300]);
    }

    /// Enumerate the real repos and classify a candidate from each over the
    /// network. Opt-in (`cargo test -- --ignored live_repo`) because it needs
    /// internet; the fixtures above are the CI contract. Worth keeping: it is
    /// the only check that the tree API still returns the shape assumed here,
    /// and that a range read really can classify a multi-gigabyte file.
    #[tokio::test]
    #[ignore = "hits the Hugging Face API"]
    async fn live_repo_enumeration_and_remote_classification() {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .build()
            .unwrap();

        for repo in [
            "unsloth/gemma-4-12b-it-GGUF",
            "unsloth/gemma-4-31B-it-GGUF",
        ] {
            let listing = enumerate_repo_ggufs(&client, repo).await.expect(repo);
            println!(
                "\n=== {repo}: {} chat, {} projector, {} draft",
                listing.chat.len(),
                listing.projectors.len(),
                listing.drafts.len()
            );
            for entry in listing
                .chat
                .iter()
                .chain(&listing.projectors)
                .chain(&listing.drafts)
            {
                println!(
                    "  {:>10?} {:<22} {:>7.2} GB  {}",
                    entry.role,
                    entry.label,
                    entry.total_bytes as f64 / 1e9,
                    entry.primary().path
                );
            }

            assert!(!listing.chat.is_empty(), "{repo} should list chat models");
            assert!(!listing.projectors.is_empty(), "{repo} ships projectors");
            assert!(!listing.drafts.is_empty(), "{repo} ships an MTP head");

            // No duplicate oids survived, and every entry has a real size.
            let mut oids = std::collections::HashSet::new();
            for entry in listing.chat.iter().chain(&listing.drafts) {
                assert!(entry.total_bytes > 0, "{} has no size", entry.label);
                if let Some(oid) = &entry.primary().sha256 {
                    assert!(oids.insert(oid.clone()), "duplicate oid for {}", entry.label);
                }
            }

            // The header probe must agree with the filename guess.
            let smallest = &listing.chat[0];
            let identity = classify_remote(&client, &smallest.primary().url)
                .await
                .expect("remote classify");
            println!(
                "  probed {} -> arch={:?} emb={:?} role={:?}",
                smallest.label,
                identity.architecture,
                identity.embedding_length,
                gguf::classify(&identity)
            );
            assert_eq!(gguf::classify(&identity), GgufRole::Chat);

            let projector = classify_remote(&client, &listing.projectors[0].primary().url)
                .await
                .expect("remote classify projector");
            assert_eq!(gguf::classify(&projector), GgufRole::Projector);

            let draft = classify_remote(&client, &listing.drafts[0].primary().url)
                .await
                .expect("remote classify draft");
            assert_eq!(gguf::classify(&draft), GgufRole::Draft);
        }
    }

    /// NVIDIA gets the MTP head by default, but only one the launcher loads.
    #[test]
    fn mtp_head_is_recommended_on_nvidia_when_it_will_load() {
        use crate::llm::hardware::BudgetKind;
        assert!(draft_recommended(BudgetKind::NvidiaDedicated, true));
        assert!(draft_recommended(BudgetKind::NvidiaUnified, true));
        assert!(!draft_recommended(BudgetKind::NvidiaUnified, false));
        for kind in [BudgetKind::AppleUnified, BudgetKind::AmdDedicated, BudgetKind::Unknown] {
            assert!(!draft_recommended(kind, true), "{kind:?}");
        }
    }

    /// Same rule as the launcher: the output width decides. Qwen3.8's head
    /// shares its model's architecture but declares no output width, so it
    /// never loads and must not be fetched by default.
    #[test]
    fn remote_head_pairs_by_output_width() {
        let geometry = |architecture: &str, width: u64, out: u64| -> gguf::GgufKvGeometry {
            serde_json::from_value(serde_json::json!({
                "architecture": architecture, "block_count": 4, "head_count": 8,
                "head_count_kv": 8, "head_dim": 128, "full_bytes_per_token": 0,
                "swa_bytes_per_token": 0, "sliding_window": null, "full_layers": 4,
                "swa_layers": 0, "embedding_length": width, "embedding_length_out": out,
            }))
            .unwrap()
        };
        let head = geometry("gemma4-assistant", 1024, 3840);
        assert!(remote_draft_pairs(&head, &geometry("gemma4", 3840, 0)));
        assert!(!remote_draft_pairs(&head, &geometry("gemma4", 5376, 0)));
        assert!(!remote_draft_pairs(&geometry("qwen35", 5120, 0), &geometry("qwen35", 5120, 0)));
    }

    /// The published Qwen3.8-27B head against the published model, from the
    /// same range read the browser makes. The head's metadata copies the
    /// model's, so only the tensor count in the fixed header separates them —
    /// this is the check that the real files still look that way.
    #[tokio::test]
    #[ignore = "hits the Hugging Face API"]
    async fn live_qwen_head_is_not_a_chat_model() {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .build()
            .unwrap();
        let listing = enumerate_repo_ggufs(&client, "unsloth/Qwen3.8-27B-GGUF")
            .await
            .expect("listing");
        let head = classify_remote(&client, &listing.drafts[0].primary().url)
            .await
            .expect("remote classify head");
        println!(
            "head: arch={:?} type={:?} blocks={:?} nextn={:?} out={:?} tensors={:?}",
            head.architecture,
            head.general_type,
            head.block_count,
            head.nextn_predict_layers,
            head.embedding_length_out,
            head.tensor_count
        );
        assert_eq!(gguf::classify(&head), GgufRole::Draft);

        let model = classify_remote(&client, &listing.chat[0].primary().url)
            .await
            .expect("remote classify model");
        println!("model: blocks={:?} tensors={:?}", model.block_count, model.tensor_count);
        assert_eq!(gguf::classify(&model), GgufRole::Chat);
    }

    /// The whole browse flow against live repos and this machine's real
    /// memory budget. Opt-in like the enumeration test above.
    #[tokio::test]
    #[ignore = "hits the Hugging Face API"]
    async fn live_browse_ranks_and_recommends() {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .build()
            .unwrap();

        for repo in [
            "unsloth/gemma-4-E4B-it-GGUF",
            "unsloth/gemma-4-31B-it-GGUF",
        ] {
            let browse = browse_chat_models(&client, repo, 7, 8192, None).await.expect(repo);
            println!(
                "\n=== {repo}\n    budget {:.1} GB usable of {:.1} GB ({})",
                browse.budget.usable_bytes as f64 / 1e9,
                browse.budget.total_bytes as f64 / 1e9,
                browse.budget.source,
            );
            for option in &browse.options {
                println!(
                    "  {:<14} {:>6.2} GB  need {:>6.2} GB (kv {:>5.2})  {:?}{}{}",
                    option.label,
                    option.total_bytes as f64 / 1e9,
                    option.fit.required_bytes as f64 / 1e9,
                    option.fit.kv_bytes as f64 / 1e9,
                    option.fit.verdict,
                    if option.recommended { "  <= RECOMMENDED" } else { "" },
                    if option.installed { "  [installed]" } else { "" },
                );
            }
            if let Some(projector) = &browse.projector {
                println!(
                    "  + vision  {:<10} {:.2} GB -> {}",
                    projector.label,
                    projector.total_bytes as f64 / 1e9,
                    projector.destination
                );
            }
            if let Some(draft) = &browse.draft {
                println!(
                    "  + speedup {:<10} {:.2} GB -> {}",
                    draft.label,
                    draft.total_bytes as f64 / 1e9,
                    draft.destination
                );
            }

            assert_eq!(
                browse.options.iter().filter(|o| o.recommended).count(),
                1,
                "exactly one recommendation"
            );
            // The KV term must be real, not the silent zero of a failed probe.
            assert!(browse.options[0].fit.kv_bytes > 0, "KV should be measured");
            // Projector destinations must name their model, or two families'
            // vision extensions would collide in models/.
            let projector = browse.projector.as_ref().expect("repo ships a projector");
            assert!(
                projector.destination.contains("gemma-4"),
                "projector destination {} does not name its model",
                projector.destination
            );
        }
    }

    /// The repos the bundled stories name. Opt-in (network), but the one
    /// check that these particular stories can actually be played: each must
    /// yield a recommendable chat model, and none may offer something that is
    /// not a model at all.
    #[tokio::test]
    #[ignore = "hits the Hugging Face API"]
    async fn story_repos_resolve_to_a_playable_model() {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .build()
            .unwrap();

        for repo in [
            "unsloth/gemma-4-26B-A4B-it-qat-GGUF",
            "unsloth/Qwen3.8-27B-GGUF",
            "unsloth/Mistral-Small-3.2-24B-Instruct-2506-GGUF",
        ] {
            let browse = browse_chat_models(&client, repo, 7, 8192, None).await.expect(repo);
            let recommended = browse
                .options
                .iter()
                .find(|o| o.recommended)
                .unwrap_or_else(|| panic!("{repo} recommended nothing"));
            println!(
                "\n{repo}\n  {} chat options, recommends {} at {:.2} GB ({:?}, kv {:.2} GB)\n  vision: {:?}  speedup: {:?}",
                browse.options.len(),
                recommended.label,
                recommended.total_bytes as f64 / 1e9,
                recommended.fit.verdict,
                recommended.fit.kv_bytes as f64 / 1e9,
                browse.projector.as_ref().map(|p| &p.destination),
                browse.draft.as_ref().map(|d| &d.destination),
            );

            assert!(!browse.options.is_empty(), "{repo} listed no chat models");
            // An importance matrix or other non-model must never appear.
            for option in &browse.options {
                assert!(
                    !option.path.to_lowercase().contains("imatrix"),
                    "{repo} offered {} as a chat model",
                    option.path
                );
                assert!(
                    option.total_bytes > 100_000_000,
                    "{repo} offered a suspiciously small {} ({} bytes)",
                    option.label,
                    option.total_bytes
                );
            }
        }
    }

    // ── Why a row is hidden ──────────────────────────────────────────────

    fn option_for(label: &str, verdict: crate::llm::fit::FitVerdict, required: u64) -> ChatModelOption {
        ChatModelOption {
            label: label.to_string(),
            bits_per_weight: bits_per_weight(label),
            path: format!("m-{label}.gguf"),
            url: String::new(),
            sha256: None,
            total_bytes: required,
            file_count: 1,
            fit: crate::llm::fit::FitEstimate {
                verdict,
                basis: crate::llm::fit::FitBasis::Estimated,
                weights_bytes: required,
                kv_bytes: 0,
                overhead_bytes: 0,
                required_bytes: required,
                budget_bytes: 20_000_000_000,
                n_parallel: 7,
                per_slot_ctx: 8192,
                device_bytes: required,
                host_bytes: 0,
                spill_fraction: 0.0,
                host_budget_bytes: 0,
                cpu_layers: 0,
                light_spill: false,
            },
            installed: false,
            recommended: false,
            authored: false,
            hidden_reason: None,
            heavily_compressed: bits_per_weight(label).is_some_and(|b| b <= HEAVILY_COMPRESSED_MAX_BITS),
        }
    }

    fn reason(label: &str, verdict: crate::llm::fit::FitVerdict, required: u64) -> Option<HiddenReason> {
        hidden_reason_for(
            &option_for(label, verdict, required),
            crate::llm::history::HistoryVerdict::Unknown,
        )
    }

    #[test]
    fn a_quant_that_fits_and_is_sensible_is_shown() {
        assert_eq!(reason("Q4_K_M", crate::llm::fit::FitVerdict::Fits, 8_000_000_000), None);
        assert_eq!(reason("UD-Q5_K_XL", crate::llm::fit::FitVerdict::Fits, 9_000_000_000), None);
    }

    #[test]
    fn size_reasons_distinguish_hopeless_from_marginal() {
        use crate::llm::fit::FitVerdict;
        // Just over the line: worth showing behind the expander as a maybe.
        assert_eq!(
            reason("Q6_K", FitVerdict::WontFit, 21_000_000_000),
            Some(HiddenReason::MayNotFit)
        );
        // Far over: no context or slot change closes this gap.
        assert_eq!(
            reason("BF16", FitVerdict::WontFit, 60_000_000_000),
            Some(HiddenReason::FarTooLarge)
        );
        // Fits, but with no headroom.
        assert_eq!(
            reason("Q6_K", FitVerdict::Tight, 19_000_000_000),
            Some(HiddenReason::MayNotFit)
        );
    }

    #[test]
    fn quality_reasons_cover_both_ends_of_the_ladder() {
        use crate::llm::fit::FitVerdict;
        // Full precision: twice the size of Q8 for nothing audible.
        assert_eq!(
            reason("F16", FitVerdict::Fits, 15_000_000_000),
            Some(HiddenReason::NoBetterThanSmaller)
        );
        // Two and three bit: shown (with a label), since on a minimum-spec
        // machine the 3-bit file is the one to play.
        assert_eq!(reason("UD-IQ2_M", FitVerdict::Fits, 4_000_000_000), None);
        assert_eq!(reason("Q3_K_S", FitVerdict::Fits, 5_000_000_000), None);
        // Pre-K-quant formats are strictly worse than a K-quant of the size.
        assert_eq!(
            reason("Q4_0", FitVerdict::Fits, 6_700_000_000),
            Some(HiddenReason::OlderFormat)
        );
        assert_eq!(
            reason("Q5_1", FitVerdict::Fits, 7_000_000_000),
            Some(HiddenReason::OlderFormat)
        );
        // ...but a K-quant that merely contains those digits is not legacy.
        assert_eq!(reason("Q4_K_M", FitVerdict::Fits, 7_000_000_000), None);
        assert_eq!(reason("Q5_K_S", FitVerdict::Fits, 8_000_000_000), None);
    }

    /// The compression label rides beside the fit badge and is independent
    /// of whether the row is hidden or recommended.
    #[test]
    fn two_and_three_bit_rows_carry_a_compression_label() {
        use crate::llm::fit::FitVerdict;
        for label in ["UD-IQ2_M", "Q3_K_S", "UD-Q3_K_XL", "UD-IQ3_XXS"] {
            assert!(option_for(label, FitVerdict::Fits, 5_000_000_000).heavily_compressed, "{label}");
        }
        for label in ["Q4_K_S", "UD-Q4_K_XL", "Q5_K_M", "Q8_0", "BF16", "MXFP4_MOE"] {
            assert!(!option_for(label, FitVerdict::Fits, 5_000_000_000).heavily_compressed, "{label}");
        }
    }

    /// A spill that needs most of the usable RAM is hidden as "may not fit",
    /// like a tight load on the card.
    #[test]
    fn tight_spill_hides_as_may_not_fit() {
        use crate::llm::fit::FitVerdict;
        assert_eq!(
            reason("UD-Q4_K_S", FitVerdict::TightSpill, 16_000_000_000),
            Some(HiddenReason::MayNotFit)
        );
    }

    /// A refusal for RAM is judged against the RAM budget: 1.2× over is a
    /// maybe, 1.5× over is hopeless — whatever the card's budget says.
    #[test]
    fn a_host_bound_refusal_is_judged_against_ram() {
        use crate::llm::fit::{FitVerdict, SPILL_SERVER_OVERHEAD_BYTES};
        let ram_bound = |host_bytes: u64| {
            let mut option = option_for("UD-Q6_K", FitVerdict::WontFit, 23_000_000_000);
            option.fit.device_bytes = 6_000_000_000; // inside the 20 GB card budget
            option.fit.host_bytes = host_bytes;
            option.fit.host_budget_bytes = 20_000_000_000;
            option.fit.required_bytes = option.fit.device_bytes + host_bytes;
            hidden_reason_for(&option, crate::llm::history::HistoryVerdict::Unknown)
        };
        let gib = 1024 * 1024 * 1024;
        assert_eq!(
            ram_bound(24_000_000_000 - SPILL_SERVER_OVERHEAD_BYTES),
            Some(HiddenReason::MayNotFit)
        );
        assert_eq!(ram_bound(30 * gib), Some(HiddenReason::FarTooLarge));
    }

    /// A file the engine already failed to read is hidden for that reason
    /// specifically — not as "too large", which would invite retrying.
    #[test]
    fn an_unreadable_model_is_hidden_as_unloadable() {
        assert_eq!(
            hidden_reason_for(
                &option_for("Q6_K", crate::llm::fit::FitVerdict::Fits, 8_000_000_000),
                crate::llm::history::HistoryVerdict::Unsupported,
            ),
            Some(HiddenReason::WontLoadHere)
        );
    }

    /// Whatever is wrong with it, the player is entitled to see what the
    /// story was actually written against.
    #[test]
    fn the_authored_quant_is_never_hidden() {
        let mut option = option_for("BF16", crate::llm::fit::FitVerdict::WontFit, 60_000_000_000);
        option.authored = true;
        assert_eq!(
            hidden_reason_for(&option, crate::llm::history::HistoryVerdict::Unsupported),
            None
        );
    }

    #[test]
    fn repo_ids_become_readable_names() {
        assert_eq!(
            display_name_for_repo("unsloth/Qwen3.8-27B-GGUF"),
            "Unsloth — Qwen3.8 27B"
        );
        assert_eq!(
            display_name_for_repo("unsloth/Mistral-Small-3.2-24B-Instruct-2506-GGUF"),
            "Unsloth — Mistral Small 3.2 24B Instruct 2506"
        );
        // No org, and no format suffix to strip.
        assert_eq!(display_name_for_repo("my-model"), "my model");
    }

    // ── Quantization families and backend preference ────────────────────

    #[test]
    fn labels_sort_into_quantization_families() {
        assert_eq!(quant_family("UD-Q4_K_XL"), QuantFamily::UnslothDynamic);
        assert_eq!(quant_family("Q4_K_M"), QuantFamily::KQuant);
        assert_eq!(quant_family("Q6_K"), QuantFamily::KQuant);
        assert_eq!(quant_family("IQ4_XS"), QuantFamily::IQuant);
        assert_eq!(quant_family("Q4_0"), QuantFamily::Legacy);
        // A UD wrapper does NOT exempt an IQ core: UD calibration changes
        // which tensors get which format, not how IQ blocks decode — so the
        // Metal lookup-table penalty applies and the file classifies as IQ.
        // (Reversed 2026-09-08 from "UD wins"; the ranking-table header
        // explains why these calls are expected to move.)
        assert_eq!(quant_family("UD-IQ2_M"), QuantFamily::IQuant);
        assert_eq!(quant_family("MXFP4_MOE"), QuantFamily::Microscaling);
    }

    /// The one preference that genuinely changes by machine. An i-quant
    /// decodes through a lookup table, which Metal handles far worse than
    /// CUDA, so the same file is a fair pick on NVIDIA and a poor one on a
    /// Mac. Everything else ranks the same everywhere.
    #[test]
    fn i_quants_rank_lower_on_metal_than_on_cuda() {
        assert!(
            variant_rank("IQ4_XS", Accelerator::Cuda)
                < variant_rank("IQ4_XS", Accelerator::Metal)
        );
        // On CUDA an i-quant still sits behind a plain K-quant, but ahead of
        // the legacy formats.
        assert!(
            variant_rank("Q4_K_M", Accelerator::Cuda) < variant_rank("IQ4_XS", Accelerator::Cuda)
        );
        assert!(
            variant_rank("IQ4_XS", Accelerator::Cuda) < variant_rank("Q4_0", Accelerator::Cuda)
        );
        // On Metal it falls behind legacy-adjacent territory.
        assert!(
            variant_rank("IQ4_XS", Accelerator::Metal) > variant_rank("Q4_K_M", Accelerator::Metal)
        );
        // Dynamic quants lead on every backend.
        for accel in [Accelerator::Metal, Accelerator::Cuda, Accelerator::Rocm, Accelerator::Cpu] {
            assert_eq!(variant_rank("UD-Q4_K_XL", accel), 0, "{accel:?}");
        }
    }

    // ── One row per bit-depth ────────────────────────────────────────────

    fn sized(label: &str, bytes: u64) -> ChatModelOption {
        option_for(label, crate::llm::fit::FitVerdict::Fits, bytes)
    }

    /// The complaint this exists for: `Q5_K_M` and `UD-Q5_K_XL` at the same
    /// size are not a choice anyone can make usefully.
    #[test]
    fn one_row_survives_per_bit_depth() {
        let options = vec![
            sized("Q4_K_S", 6_760_000_000),
            sized("Q4_K_M", 7_120_000_000),
            sized("UD-Q4_K_XL", 7_370_000_000),
            sized("Q5_K_S", 8_200_000_000),
            sized("Q5_K_M", 8_410_000_000),
            sized("UD-Q5_K_XL", 8_610_000_000),
            sized("Q8_0", 12_670_000_000),
        ];
        let kept = collapse_to_one_per_tier(options, Accelerator::Metal);

        let labels: Vec<&str> = kept.iter().map(|o| o.label.as_str()).collect();
        assert_eq!(labels, vec!["UD-Q4_K_XL", "UD-Q5_K_XL", "Q8_0"]);
    }

    #[test]
    fn the_surviving_variant_follows_the_backend() {
        let options = vec![sized("IQ4_XS", 6_380_000_000), sized("Q4_K_M", 7_120_000_000)];
        // Metal: the K-quant, despite being the larger file.
        assert_eq!(
            collapse_to_one_per_tier(options.clone(), Accelerator::Metal)[0].label,
            "Q4_K_M"
        );
        // CUDA: still the K-quant on quality, but the gap is a ranking away
        // rather than a penalty — verified by the rank test above.
        assert_eq!(
            collapse_to_one_per_tier(options, Accelerator::Cuda)[0].label,
            "Q4_K_M"
        );
    }

    /// Same family, same width, same verdict: the larger file wins — more
    /// of it kept at a higher precision. A worse verdict loses the tie.
    #[test]
    fn ties_within_a_family_go_to_the_larger_file_that_fits_as_well() {
        use crate::llm::fit::FitVerdict;
        let options = vec![sized("Q5_K_M", 8_410_000_000), sized("Q5_K_S", 8_200_000_000)];
        assert_eq!(
            collapse_to_one_per_tier(options, Accelerator::Metal)[0].label,
            "Q5_K_M"
        );
        let options = vec![
            option_for("Q5_K_M", FitVerdict::Tight, 8_410_000_000),
            sized("Q5_K_S", 8_200_000_000),
        ];
        assert_eq!(
            collapse_to_one_per_tier(options, Accelerator::Metal)[0].label,
            "Q5_K_S"
        );
        // The min-spec case: both 3-bit dynamic quants spill comfortably,
        // so the XL survives for the pick.
        let options = vec![
            option_for("UD-Q3_K_M", FitVerdict::FitsSpill, 12_723_000_000),
            option_for("UD-Q3_K_XL", FitVerdict::FitsSpill, 12_906_000_000),
            option_for("UD-IQ3_S", FitVerdict::FitsSpill, 11_285_000_000),
        ];
        assert_eq!(
            collapse_to_one_per_tier(options, Accelerator::Cuda)[0].label,
            "UD-Q3_K_XL"
        );
    }

    #[test]
    fn memory_test_keeps_and_recommends_the_downloaded_q5_m() {
        let mut authored = sized("UD-Q6_K", 21_600_000_000);
        authored.authored = true;
        let mut installed = sized("UD-Q5_K_M", 19_700_000_000);
        installed.installed = true;
        // Exercise both listing orders: a later tier winner must not evict
        // an installed row, and an earlier winner must not hide one either.
        for mut options in [
            vec![authored.clone(), installed.clone(), sized("UD-Q5_K_S", 17_600_000_000)],
            vec![sized("UD-Q5_K_S", 17_600_000_000), installed.clone(), authored.clone()],
        ] {
            options = collapse_to_one_per_tier(options, Accelerator::Metal);
            assert_eq!(options.len(), 3);
            assert_eq!(options[recommended_option_index(&options, &HashMap::new()).unwrap()].label, "UD-Q5_K_M");
        }
    }

    #[test]
    fn installed_models_win_despite_estimates_or_download_quality_preferences() {
        use crate::llm::fit::FitVerdict;
        for label in ["Q4_0", "UD-Q5_K_M", "Q8_0", "BF16"] {
            for verdict in [FitVerdict::Fits, FitVerdict::Tight, FitVerdict::WontFit, FitVerdict::Unknown] {
                let mut installed = option_for(label, verdict, 25_000_000_000);
                installed.installed = true;
                let options = vec![sized("UD-Q5_K_S", 17_600_000_000), installed];
                assert_eq!(recommended_option_index(&options, &HashMap::new()), Some(1), "{label}: {verdict:?}");
            }
        }
    }

    #[test]
    fn low_quants_and_known_failures_never_get_recommended_even_when_authored() {
        use crate::llm::fit::{FitBasis, FitVerdict};
        use crate::llm::history::HistoryVerdict;
        let mut failed = option_for("UD-Q6_K", FitVerdict::WontFit, 21_600_000_000);
        failed.fit.basis = FitBasis::Measured;
        failed.authored = true;
        let mut unsupported = sized("UD-Q5_K_M", 19_700_000_000);
        unsupported.hidden_reason = Some(HiddenReason::WontLoadHere);
        let histories = HashMap::from([
            (failed.path.clone(), HistoryVerdict::Refuted),
            (unsupported.path.clone(), HistoryVerdict::Unsupported),
        ]);
        for mut rejected in [sized("IQ2_XXS", 4_000_000_000), sized("UD-Q2_K_XL", 6_000_000_000), failed, unsupported] {
            rejected.installed = true;
            assert_eq!(recommended_option_index(&[rejected.clone()], &histories), None);
            assert_eq!(recommended_option_index(&[rejected, sized("Q4_K_M", 15_000_000_000)], &histories), Some(1));
        }
        // Three bits is the floor, not below it: an installed Q3 is a pick.
        let mut q3 = sized("Q3_K_M", 6_000_000_000);
        q3.installed = true;
        assert_eq!(recommended_option_index(&[q3], &histories), Some(0));
    }

    /// Among installed files that all work, the one that runs best here
    /// wins: on the min-spec laptop the 3-bit file spills comfortably and
    /// the 4-bit one fills the machine, so the 3-bit one is the pick.
    #[test]
    fn among_installed_files_the_better_verdict_wins() {
        use crate::llm::fit::FitVerdict;
        use crate::llm::history::HistoryVerdict;
        use crate::llm::measure::Placement;
        let mut q3 = option_for("UD-Q3_K_M", FitVerdict::FitsSpill, 12_723_000_000);
        let mut q4 = option_for("UD-Q4_K_S", FitVerdict::TightSpill, 16_500_000_000);
        q3.installed = true;
        q4.installed = true;
        let proven = |path: &str| {
            (
                path.to_string(),
                HistoryVerdict::Proven {
                    total_bytes: 17_000_000_000,
                    device_bytes: 7_000_000_000,
                    placement: Placement::DenseSpill,
                },
            )
        };
        let histories = HashMap::from([proven(&q3.path), proven(&q4.path)]);
        let options = vec![q4.clone(), q3.clone()];
        assert_eq!(recommended_option_index(&options, &histories), Some(1));
        // Same verdict: the wider one.
        q3.fit.verdict = FitVerdict::TightSpill;
        let options = vec![q4, q3];
        assert_eq!(recommended_option_index(&options, &histories), Some(0));
    }

    #[test]
    fn multiple_downloaded_variants_survive_and_proven_one_wins() {
        use crate::llm::fit::{FitBasis, FitVerdict};
        use crate::llm::history::HistoryVerdict;
        let mut first = sized("UD-Q5_K_S", 17_600_000_000);
        first.installed = true;
        let mut proven = sized("UD-Q5_K_M", 19_700_000_000);
        proven.installed = true;
        proven.fit.basis = FitBasis::Measured;
        // A successful measured load can exceed today's estimated budget;
        // that is not evidence of a failed load.
        proven.fit.verdict = FitVerdict::WontFit;
        let histories = HashMap::from([
            (
                proven.path.clone(),
                HistoryVerdict::Proven {
                    total_bytes: 21_000_000_000,
                    device_bytes: 0,
                    placement: crate::llm::measure::Placement::Unknown,
                },
            ),
        ]);
        let options = collapse_to_one_per_tier(vec![first, proven], Accelerator::Metal);
        assert_eq!(options.len(), 2);
        assert_eq!(recommended_option_index(&options, &histories), Some(1));
    }

    // ── Quants that run with their experts in system RAM ─────────────────

    /// "Fits — slower" is an offer, not a warning: it is listed up front,
    /// unlike a tight or oversized quant.
    #[test]
    fn a_quant_that_fits_with_a_spill_is_shown() {
        use crate::llm::fit::FitVerdict;
        assert_eq!(reason("UD-Q4_K_M", FitVerdict::FitsSpill, 16_900_000_000), None);
        // A 3-bit one too — labelled, not hidden.
        assert_eq!(reason("UD-Q3_K_XL", FitVerdict::FitsSpill, 13_000_000_000), None);
        assert!(option_for("UD-Q3_K_XL", FitVerdict::FitsSpill, 13_000_000_000).heavily_compressed);
        // The other quality rules still apply.
        assert_eq!(
            reason("Q4_0", FitVerdict::FitsSpill, 15_000_000_000),
            Some(HiddenReason::OlderFormat)
        );
    }

    /// A quant that sits entirely on the card always beats one that spills.
    #[test]
    fn a_full_fit_is_recommended_over_a_spill() {
        use crate::llm::fit::FitVerdict;
        let options = vec![
            option_for("UD-Q5_K_M", FitVerdict::FitsSpill, 21_000_000_000),
            sized("UD-Q4_K_M", 16_900_000_000),
        ];
        assert_eq!(recommended_option_index(&options, &HashMap::new()), Some(1));
    }

    /// Among quants that all spill comfortably, the widest at or under six
    /// bits wins — the best the machine can hold.
    #[test]
    fn among_spilling_quants_the_widest_comfortable_one_is_recommended() {
        use crate::llm::fit::FitVerdict;
        let options = vec![
            option_for("UD-Q6_K", FitVerdict::WontFit, 23_000_000_000),
            option_for("UD-Q5_K_M", FitVerdict::FitsSpill, 21_000_000_000),
            option_for("UD-Q4_K_M", FitVerdict::FitsSpill, 16_900_000_000),
            option_for("UD-Q3_K_XL", FitVerdict::FitsSpill, 13_000_000_000),
        ];
        assert_eq!(
            options[recommended_option_index(&options, &HashMap::new()).unwrap()].label,
            "UD-Q5_K_M"
        );
    }

    /// A 16 GB card beside 64 GB of RAM: every size spills comfortably as far
    /// as RAM goes, with the spill shares the estimate gives the 26B-A4B
    /// ladder there. The pick is the widest that keeps most of itself on the
    /// card (four bits), not the widest that loads (six).
    #[test]
    fn a_light_spill_is_recommended_over_a_wider_heavy_one() {
        use crate::llm::fit::FitVerdict;
        let spilling = |label: &str, total_bytes: u64, spill_fraction: f32| {
            let mut option = option_for(label, FitVerdict::FitsSpill, total_bytes);
            option.fit.spill_fraction = spill_fraction;
            option
        };
        let options = vec![
            spilling("UD-Q6_K_XL", 23_300_000_000, 0.50),
            spilling("UD-Q5_K_XL", 21_300_000_000, 0.47),
            spilling("UD-Q4_K_XL", 17_000_000_000, 0.36),
            spilling("UD-Q3_K_XL", 12_900_000_000, 0.22),
        ];
        assert_eq!(
            options[recommended_option_index(&options, &HashMap::new()).unwrap()].label,
            "UD-Q4_K_XL"
        );

        // A small card: nothing is light, so the widest comfortable one
        // stands, as before.
        let small_card = vec![
            spilling("UD-Q6_K_XL", 23_300_000_000, 0.78),
            spilling("UD-Q3_K_XL", 12_900_000_000, 0.62),
        ];
        assert_eq!(
            options_label(&small_card, recommended_option_index(&small_card, &HashMap::new())),
            "UD-Q6_K_XL"
        );

        // A full fit still beats any spill, and an unknown split (a share
        // of zero) is not taken for a light one.
        let mut with_full = options.clone();
        with_full.push(sized("UD-Q2_K_XL", 10_500_000_000));
        with_full.push(sized("UD-Q3_K_M", 12_700_000_000));
        assert_eq!(
            options_label(&with_full, recommended_option_index(&with_full, &HashMap::new())),
            "UD-Q3_K_M"
        );
        let unknown_split = vec![
            spilling("UD-Q6_K_XL", 23_300_000_000, 0.0),
            spilling("UD-Q4_K_XL", 17_000_000_000, 0.36),
        ];
        assert_eq!(
            options_label(&unknown_split, recommended_option_index(&unknown_split, &HashMap::new())),
            "UD-Q4_K_XL"
        );
    }

    fn options_label(options: &[ChatModelOption], index: Option<usize>) -> &str {
        &options[index.expect("a pick")].label
    }

    /// The min-spec laptop's ladder: the 3-bit file is the only comfortable
    /// one, so it is the pick — a tight spill never is, and when only tight
    /// rows remain there is no pick at all (the sibling fallback's cue).
    #[test]
    fn a_tight_spill_is_never_recommended() {
        use crate::llm::fit::FitVerdict;
        let options = vec![
            option_for("UD-Q6_K", FitVerdict::WontFit, 23_000_000_000),
            option_for("UD-Q5_K_M", FitVerdict::WontFit, 21_000_000_000),
            option_for("UD-Q4_K_S", FitVerdict::TightSpill, 16_500_000_000),
            option_for("UD-Q3_K_XL", FitVerdict::FitsSpill, 12_900_000_000),
        ];
        assert_eq!(
            options[recommended_option_index(&options, &HashMap::new()).unwrap()].label,
            "UD-Q3_K_XL"
        );
        let only_tight = vec![
            option_for("UD-Q4_K_S", FitVerdict::TightSpill, 16_500_000_000),
            option_for("UD-Q3_K_XL", FitVerdict::Tight, 12_900_000_000),
        ];
        assert_eq!(recommended_option_index(&only_tight, &HashMap::new()), None);
    }

    /// Six bits now beats five when both sit on the card, and eight is
    /// listed but never the pick.
    #[test]
    fn the_widest_fitting_quant_up_to_six_bits_is_recommended() {
        let options = vec![
            sized("UD-Q4_K_XL", 16_000_000_000),
            sized("UD-Q5_K_M", 21_000_000_000),
            sized("UD-Q6_K", 23_000_000_000),
            sized("Q8_0", 26_800_000_000),
        ];
        assert_eq!(
            options[recommended_option_index(&options, &HashMap::new()).unwrap()].label,
            "UD-Q6_K"
        );
        let only_q8 = vec![sized("Q8_0", 26_800_000_000)];
        assert_eq!(recommended_option_index(&only_q8, &HashMap::new()), None);
    }

    /// With a sibling standing in, the pick is the sibling's; without one it
    /// is the repo's own; with neither there is none.
    #[test]
    fn pick_follows_the_fallback_when_present() {
        use crate::llm::fit::FitVerdict;
        use super::test_support::{browse, option};
        let big = "unsloth/gemma-4-26B-A4B-it-GGUF";
        let small = "unsloth/gemma-4-E4B-it-GGUF";
        let mut requested = browse(
            big,
            vec![option(big, "UD-Q3_K_XL", FitVerdict::TightSpill, 12_900_000_000)],
        );
        assert!(pick(&requested).is_none());

        let mut e4b = option(small, "UD-Q5_K_XL", FitVerdict::Fits, 6_600_000_000);
        e4b.recommended = true;
        requested.fallback = Some(Box::new(browse(small, vec![e4b])));
        assert_eq!(pick(&requested).map(|o| o.label.as_str()), Some("UD-Q5_K_XL"));

        let mut own = option(big, "UD-Q3_K_XL", FitVerdict::FitsSpill, 12_900_000_000);
        own.recommended = true;
        let alone = browse(big, vec![own]);
        assert_eq!(pick(&alone).map(|o| o.label.as_str()), Some("UD-Q3_K_XL"));
    }

    /// The author's file is the one the story was written against, so it
    /// survives even when a sibling of its width would have won.
    #[test]
    fn the_authored_quant_survives_collapsing() {
        let mut authored = sized("Q5_K_M", 8_410_000_000);
        authored.authored = true;
        let options = vec![authored, sized("UD-Q5_K_XL", 8_610_000_000)];

        let labels: Vec<String> = collapse_to_one_per_tier(options, Accelerator::Metal)
            .into_iter()
            .map(|o| o.label)
            .collect();
        assert!(labels.contains(&"Q5_K_M".to_string()));
        assert_eq!(labels.len(), 2, "the winner of the tier is kept too");
    }

    #[test]
    fn quant_labels_yield_their_bit_width() {
        assert_eq!(bits_per_weight("Q4_K_M"), Some(4));
        assert_eq!(bits_per_weight("Q8_0"), Some(8));
        assert_eq!(bits_per_weight("UD-Q5_K_XL"), Some(5));
        assert_eq!(bits_per_weight("UD-IQ2_XXS"), Some(2));
        assert_eq!(bits_per_weight("IQ4_NL"), Some(4));
        assert_eq!(bits_per_weight("Q6_K"), Some(6));
        assert_eq!(bits_per_weight("BF16"), Some(16));
        assert_eq!(bits_per_weight("F16"), Some(16));
        assert_eq!(bits_per_weight("F32"), Some(32));
        // Microscaling FP formats carry their width after the FP.
        assert_eq!(bits_per_weight("MXFP4_MOE"), Some(4));
        assert_eq!(bits_per_weight("NVFP4"), Some(4));
        assert_eq!(bits_per_weight("mtp-gemma-4-12b-it"), None);
    }

    /// The screenshot pair this exists for: `UD-IQ4_XS` and `MXFP4_MOE` both
    /// showed as separate rows because MXFP4's bits didn't parse. Now they
    /// share the 4-bit tier and the backend decides: MXFP4 has native
    /// kernels everywhere, while a UD-IQ file still pays IQ's lookup-table
    /// decode cost on Metal.
    #[test]
    fn microscaling_joins_the_four_bit_tier_and_wins_on_metal() {
        let options = vec![
            sized("UD-IQ4_XS", 12_700_000_000),
            sized("MXFP4_MOE", 15_400_000_000),
        ];
        assert_eq!(
            collapse_to_one_per_tier(options.clone(), Accelerator::Metal)[0].label,
            "MXFP4_MOE"
        );
        // A UD wrapper does not exempt an IQ core from the penalty.
        assert!(
            variant_rank("UD-IQ4_XS", Accelerator::Metal)
                > variant_rank("MXFP4_MOE", Accelerator::Metal)
        );
        // On CUDA the i-quant's decode is fine, but microscaling still ranks
        // at least as well (native FP4 kernels, smaller file).
        assert!(
            variant_rank("MXFP4_MOE", Accelerator::Cuda)
                <= variant_rank("UD-IQ4_XS", Accelerator::Cuda)
        );
    }

    #[test]
    fn projector_destinations_are_disambiguated_by_model() {
        let entry = RepoEntry {
            label: "F16".into(),
            role: GgufRole::Projector,
            files: vec![file("mmproj-F16.gguf", 180_000_000, Some("a"))],
            total_bytes: 180_000_000,
        };
        // Two repos ship byte-different projectors under the SAME filename;
        // without rewriting, the second download overwrites the first.
        assert_eq!(
            destination_filename("unsloth/gemma-4-12b-it-GGUF", &entry),
            "mmproj-gemma-4-12b-it-F16.gguf"
        );
        assert_eq!(
            destination_filename("unsloth/gemma-4-31B-it-GGUF", &entry),
            "mmproj-gemma-4-31B-it-F16.gguf"
        );

        // A name that already identifies its model is left alone.
        let named = RepoEntry {
            label: "F16".into(),
            role: GgufRole::Projector,
            files: vec![file("mmproj-gemma-4-E4B-it-F16.gguf", 1, Some("b"))],
            total_bytes: 1,
        };
        assert_eq!(
            destination_filename("unsloth/gemma-4-E4B-it-GGUF", &named),
            "mmproj-gemma-4-E4B-it-F16.gguf"
        );

        // Chat and draft filenames are already unique; leave them be.
        let chat = RepoEntry {
            label: "Q4_K_M".into(),
            role: GgufRole::Chat,
            files: vec![file("gemma-4-12b-it-Q4_K_M.gguf", 1, Some("c"))],
            total_bytes: 1,
        };
        assert_eq!(
            destination_filename("unsloth/gemma-4-12b-it-GGUF", &chat),
            "gemma-4-12b-it-Q4_K_M.gguf"
        );
    }

    /// A GGUF that is not a model must not be listed, from either its name or
    /// its metadata. unsloth's Qwen3.8 repo ships `imatrix_unsloth.gguf` at
    /// ~10 MB with `general.type = imatrix`; listed as a chat model it would
    /// be both the smallest option and, on a constrained machine, the
    /// recommended one.
    #[test]
    fn an_importance_matrix_is_not_a_chat_model() {
        assert_eq!(role_from_path("imatrix_unsloth.gguf"), GgufRole::Other);

        let listing = build_listing(
            "unsloth/Qwen3.8-27B-GGUF",
            vec![
                file("imatrix_unsloth.gguf", 10_000_000, Some("i")),
                file("Qwen3.8-27B-Q4_K_M.gguf", 17_000_000_000, Some("q")),
            ],
        );
        assert_eq!(listing.chat.len(), 1);
        assert_eq!(listing.chat[0].primary().path, "Qwen3.8-27B-Q4_K_M.gguf");
        // With no sibling to contrast against there is no common prefix to
        // strip, so a lone entry keeps its full stem.
        assert_eq!(listing.chat[0].label, "Qwen3.8-27B-Q4_K_M");
    }

    #[test]
    fn role_guesses_cover_the_naming_conventions_seen_in_the_wild() {
        assert_eq!(role_from_path("mmproj-F16.gguf"), GgufRole::Projector);
        assert_eq!(
            role_from_path("mmproj-gemma-4-E4B-it-F16.gguf"),
            GgufRole::Projector
        );
        assert_eq!(role_from_path("MTP/mtp-x-Q8_0.gguf"), GgufRole::Draft);
        assert_eq!(role_from_path("mtp-x.gguf"), GgufRole::Draft);
        assert_eq!(role_from_path("x-eagle3-draft.gguf"), GgufRole::Draft);
        assert_eq!(role_from_path("gemma-4-12b-it-Q4_K_M.gguf"), GgufRole::Chat);
    }
}
