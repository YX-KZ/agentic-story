//! Cached Hugging Face metadata: repo file listings and remote GGUF geometry.
//!
//! Every Play press on a repo-form story needs the repo's quant ladder, and
//! the model browser needs it again moments later — previously two full tree
//! fetches plus two header probes per launch, and a hard dead-end offline.
//! This cache makes the ladder a local read: tree listings are kept for a day
//! (a repo's quant set changes rarely, and a stale ladder still names real
//! files), and GGUF geometry forever (a published file's header never
//! changes — its URL is its identity).
//!
//! Failure posture: a fetch error falls back to whatever is cached however
//! old ("stale-if-error"), and a corrupt or missing cache file simply
//! rebuilds — nothing here is worth failing a launch over. All contents are
//! public HF metadata; the file never leaves the machine.

use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::analysis::repo::RepoFile;
use crate::llm::gguf::GgufKvGeometry;

/// A day: repos gain quants occasionally, and a day-old ladder is still real.
const TREE_TTL_SECS: u64 = 24 * 60 * 60;
/// Players browse a handful of repos, not hundreds.
const MAX_TREES: usize = 20;
const MAX_GEOMETRY: usize = 200;

#[derive(Debug, Default, Serialize, Deserialize)]
struct ModelMetaCache {
    #[serde(default)]
    trees: HashMap<String, CachedTree>,
    #[serde(default)]
    geometry: HashMap<String, CachedGeometry>,
}

#[derive(Debug, Serialize, Deserialize)]
struct CachedTree {
    fetched_at: u64,
    files: Vec<RepoFile>,
}

/// Bump when `geometry_from_kvs` starts reading new header keys: an entry
/// stored by an older reader lacks them, so it is re-probed rather than
/// trusted forever. 2 = hybrid models' recurrent layers (2026-10-19).
/// 3 = Mixture-of-Experts and parameter-count keys — expert count and width,
/// feed-forward width, per-layer input width, vocabulary size, attention
/// projection widths — for estimating a remote file's weight split
/// (2026-11-10). 4 = a draft head's output width, for pairing it with its
/// model before download (2026-12-15).
const GEOMETRY_VERSION: u32 = 4;

#[derive(Debug, Serialize, Deserialize)]
struct CachedGeometry {
    stored_at: u64,
    geometry: GgufKvGeometry,
    /// Absent on entries from before versioning, which read as 0 (stale).
    #[serde(default)]
    version: u32,
}

/// How a listing was obtained — surfaced in Transparency details and in the
/// preflight's `ladder_source`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CacheStatus {
    /// Fresh from the network this call (and now cached).
    Network,
    /// Served from a cache entry inside its TTL.
    Hit,
    /// The network failed; an expired cache entry answered instead.
    Stale,
}

fn cache_path() -> PathBuf {
    crate::fs::get_paths()
        .userdata
        .join("cache")
        .join("model_meta.json")
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn load() -> ModelMetaCache {
    let Ok(text) = std::fs::read_to_string(cache_path()) else {
        return ModelMetaCache::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save(cache: &ModelMetaCache) {
    let path = cache_path();
    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    if let Ok(text) = serde_json::to_string(cache) {
        // Temp + rename, same as the engine history: a half-written cache
        // must never replace a good one.
        let temp = path.with_extension("json.tmp");
        if std::fs::write(&temp, text).is_ok() {
            let _ = std::fs::rename(&temp, &path);
        }
    }
}

/// The cached file list for a repo, with whether it is still fresh.
pub fn cached_tree(repo: &str) -> Option<(Vec<RepoFile>, bool)> {
    let cache = load();
    let entry = cache.trees.get(repo)?;
    let fresh = now().saturating_sub(entry.fetched_at) <= TREE_TTL_SECS;
    Some((entry.files.clone(), fresh))
}

pub fn store_tree(repo: &str, files: &[RepoFile]) {
    let mut cache = load();
    cache.trees.insert(
        repo.to_string(),
        CachedTree {
            fetched_at: now(),
            files: files.to_vec(),
        },
    );
    while cache.trees.len() > MAX_TREES {
        if let Some(oldest) = cache
            .trees
            .iter()
            .min_by_key(|(_, entry)| entry.fetched_at)
            .map(|(repo, _)| repo.clone())
        {
            cache.trees.remove(&oldest);
        } else {
            break;
        }
    }
    save(&cache);
}

/// A remote GGUF's KV geometry, keyed by URL — immutable once stored, since a
/// published file's header never changes (only our reading of it does: see
/// [`GEOMETRY_VERSION`]).
pub fn cached_geometry(url: &str) -> Option<GgufKvGeometry> {
    load()
        .geometry
        .get(url)
        .filter(|entry| entry.version == GEOMETRY_VERSION)
        .map(|entry| entry.geometry.clone())
}

pub fn store_geometry(url: &str, geometry: &GgufKvGeometry) {
    let mut cache = load();
    cache.geometry.insert(
        url.to_string(),
        CachedGeometry {
            stored_at: now(),
            geometry: geometry.clone(),
            version: GEOMETRY_VERSION,
        },
    );
    while cache.geometry.len() > MAX_GEOMETRY {
        if let Some(oldest) = cache
            .geometry
            .iter()
            .min_by_key(|(_, entry)| entry.stored_at)
            .map(|(url, _)| url.clone())
        {
            cache.geometry.remove(&oldest);
        } else {
            break;
        }
    }
    save(&cache);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str) -> RepoFile {
        RepoFile {
            path: path.to_string(),
            url: format!("https://huggingface.co/org/repo/resolve/main/{path}"),
            size_bytes: 1,
            sha256: None,
        }
    }

    #[test]
    fn a_tree_round_trips_and_reports_freshness() {
        let cache = ModelMetaCache {
            trees: HashMap::from([(
                "org/repo".to_string(),
                CachedTree {
                    fetched_at: now(),
                    files: vec![file("a.gguf")],
                },
            )]),
            geometry: HashMap::new(),
        };
        let text = serde_json::to_string(&cache).unwrap();
        let parsed: ModelMetaCache = serde_json::from_str(&text).unwrap();
        let entry = parsed.trees.get("org/repo").unwrap();
        assert_eq!(entry.files.len(), 1);
        assert!(now().saturating_sub(entry.fetched_at) <= TREE_TTL_SECS);
    }

    #[test]
    fn an_expired_tree_is_returned_but_marked_stale() {
        let entry = CachedTree {
            fetched_at: now().saturating_sub(TREE_TTL_SECS + 60),
            files: vec![file("a.gguf")],
        };
        let fresh = now().saturating_sub(entry.fetched_at) <= TREE_TTL_SECS;
        assert!(!fresh, "an entry past its TTL must not read as fresh");
    }

    #[test]
    fn a_corrupt_cache_file_reads_as_empty() {
        let parsed: ModelMetaCache =
            serde_json::from_str("{not json").unwrap_or_default();
        assert!(parsed.trees.is_empty());
        assert!(parsed.geometry.is_empty());
    }

    #[test]
    fn tree_eviction_drops_the_oldest() {
        let mut cache = ModelMetaCache::default();
        for i in 0..(MAX_TREES + 3) {
            cache.trees.insert(
                format!("org/repo{i}"),
                CachedTree {
                    fetched_at: i as u64,
                    files: vec![],
                },
            );
        }
        while cache.trees.len() > MAX_TREES {
            let oldest = cache
                .trees
                .iter()
                .min_by_key(|(_, entry)| entry.fetched_at)
                .map(|(repo, _)| repo.clone())
                .unwrap();
            cache.trees.remove(&oldest);
        }
        assert_eq!(cache.trees.len(), MAX_TREES);
        assert!(!cache.trees.contains_key("org/repo0"));
        assert!(!cache.trees.contains_key("org/repo2"));
        assert!(cache.trees.contains_key(&format!("org/repo{}", MAX_TREES + 2)));
    }
}
