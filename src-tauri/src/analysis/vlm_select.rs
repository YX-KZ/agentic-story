//! Which model + image reader (mmproj) pair describes images.
//!
//! One answer for the analysis loader, the Model Manager's badge, the
//! launcher's offer and "Download All":
//!
//! 1. The pair pinned in `models.yml`, when it is installed.
//! 2. Otherwise the largest installed Gemma 4 pair that fits this machine at
//!    the analysis topology. The prompt is tuned on Gemma 4, and a bigger
//!    member of the family follows it better, so a player's 26B chat model
//!    with its image reader beats an installed E4B.
//! 3. Otherwise whatever pair is installed, so analysis works at all.

use std::cmp::Reverse;
use std::collections::HashSet;
use std::path::PathBuf;

use crate::analysis::download::LocalFitContext;
use crate::fs::model_registry as registry;
use crate::llm::fit::{FitEstimate, FitVerdict};
use crate::llm::gguf::{self, GgufIdentity, GgufRole};

/// The analysis server: one slot, 8K context.
pub const VLM_N_PARALLEL: u32 = 1;
pub const VLM_CTX: u32 = 8192;

/// An installed pair, chosen for image analysis.
#[derive(Debug, Clone, PartialEq)]
pub struct VlmPair {
    /// As `models.yml` would store it: relative to `models/`, or absolute.
    pub model: String,
    pub mmproj: String,
    pub model_path: PathBuf,
    pub mmproj_path: PathBuf,
    /// Pinned in `models.yml`, rather than chosen automatically.
    pub pinned: bool,
    /// From the family the description prompt is tuned on.
    pub tuned: bool,
}

/// An installed chat-capable model, with its image reader when that is here.
#[derive(Debug, Clone)]
pub struct LocalVisionModel {
    /// Relative to `models/`.
    pub relative: String,
    pub path: PathBuf,
    pub size_bytes: u64,
    pub tuned: bool,
    /// Relative to `models/`.
    pub mmproj: Option<String>,
}

impl LocalVisionModel {
    pub fn file_name(&self) -> &str {
        self.relative.rsplit('/').next().unwrap_or(&self.relative)
    }

    /// Selectable as a chat model (`models/analysis/` holds analysis-only files).
    pub fn is_chat_model(&self) -> bool {
        !self.relative.starts_with("analysis/")
    }

    /// The Hugging Face repo it came from: its download stamp, else (a file
    /// copied in by hand) a known repo whose model name the filename carries.
    pub fn repo(&self) -> Option<String> {
        crate::analysis::download::download_stamp_url(&self.path)
            .and_then(|url| crate::analysis::repo::derive_repo_id(&url))
            .or_else(|| repo_from_filename(self.file_name()))
    }
}

/// A known repo by the model name at the start of `filename`.
pub fn repo_from_filename(filename: &str) -> Option<String> {
    let lower = filename.to_ascii_lowercase();
    registry::VLM_TIERS
        .iter()
        .find(|tier| lower.starts_with(&format!("{}-", repo_model_name(tier.repo))))
        .map(|tier| tier.repo.to_string())
}

/// `unsloth/gemma-4-E4B-it-GGUF` → `gemma-4-e4b-it`.
fn repo_model_name(repo: &str) -> String {
    let name = repo.rsplit('/').next().unwrap_or(repo).to_ascii_lowercase();
    name.trim_end_matches("-gguf").to_string()
}

/// [`registry::vlm_tier_too_slow`] for a file on disk.
pub fn too_slow_here(filename: &str, kind: crate::llm::hardware::BudgetKind) -> bool {
    repo_from_filename(filename)
        .and_then(|repo| registry::VLM_TIERS.iter().find(|tier| tier.repo == repo))
        .is_some_and(|tier| registry::vlm_tier_too_slow(tier.id, kind))
}

/// Former default files, which are never picked automatically: an upgrader
/// with only the old pair gets the download offer instead of silently
/// analysing with it. A file the current default shares is not retired.
fn retired_files() -> HashSet<&'static str> {
    registry::RETIRED_VLM_DEFAULTS
        .iter()
        .flat_map(|old| [old.model_path, old.mmproj_path])
        .filter(|path| *path != registry::VLM_MODEL_PATH && *path != registry::VLM_MMPROJ_PATH)
        .collect()
}

/// Match models with their image readers by GGUF metadata. `files` is
/// `(relative path, full path, size, identity)`.
fn match_readers(files: Vec<(String, PathBuf, u64, GgufIdentity)>) -> Vec<LocalVisionModel> {
    let retired = retired_files();
    let (models, others): (Vec<_>, Vec<_>) = files
        .into_iter()
        .filter(|(relative, ..)| !retired.contains(relative.as_str()))
        .partition(|(.., id)| gguf::classify(id) == GgufRole::Chat);
    models
        .into_iter()
        .map(|(relative, path, size_bytes, id)| {
            let mmproj = others
                .iter()
                .filter(|(.., reader)| gguf::projector_pairs_with(reader, &id))
                // Precision barely matters for a projector: smallest wins.
                .min_by_key(|(_, _, size, _)| *size)
                .map(|(relative, ..)| relative.clone());
            let tuned = id
                .architecture
                .as_deref()
                .is_some_and(|arch| arch.to_ascii_lowercase().starts_with("gemma4"));
            LocalVisionModel { relative, path, size_bytes, tuned, mmproj }
        })
        .collect()
}

/// Every installed chat-capable model, retired defaults excluded.
pub fn local_models() -> Vec<LocalVisionModel> {
    let files = crate::fs::walk_files(&crate::fs::get_paths().models)
        .into_iter()
        .filter(|file| gguf::has_gguf_extension(&file.path))
        .filter_map(|file| {
            let id = gguf::read_model_identity(&file.path).ok()?;
            let size = std::fs::metadata(&file.path).map(|m| m.len()).unwrap_or(0);
            Some((file.relative, file.path, size, id))
        })
        .collect();
    match_readers(files)
}

/// Sort key for the automatic choice; the smallest wins.
fn rank(model: &LocalVisionModel, verdict: FitVerdict, too_slow: bool) -> (u8, u8, i128) {
    let size = i128::from(model.size_bytes);
    if model.tuned && !too_slow {
        match verdict {
            FitVerdict::Fits => return (0, 0, -size),
            FitVerdict::FitsSpill => return (1, 0, -size),
            _ => {}
        }
    }
    // Nothing known to run well. The app's default first, then the smallest:
    // analysis is a batch job, so speed beats prose quality here.
    let order = match verdict {
        FitVerdict::WontFit => 2,
        _ if model.relative == registry::VLM_MODEL_PATH => 0,
        _ => 1,
    };
    (2, order, size)
}

fn best_pair(
    models: Vec<LocalVisionModel>,
    judge: impl Fn(&LocalVisionModel) -> (FitVerdict, bool),
) -> Option<LocalVisionModel> {
    models.into_iter().filter(|model| model.mmproj.is_some()).min_by_key(|model| {
        let (verdict, too_slow) = judge(model);
        rank(model, verdict, too_slow)
    })
}

/// The pair used while `models.yml` names none.
pub fn automatic_vlm_pair() -> Option<VlmPair> {
    let ready: Vec<_> = local_models().into_iter().filter(|m| m.mmproj.is_some()).collect();
    // Probing the GPU costs a process launch; one pair needs no ranking.
    let best = if ready.len() > 1 {
        let context = LocalFitContext::new(VLM_N_PARALLEL, VLM_CTX);
        best_pair(ready, |model| {
            let fit = context.assess(&model.path, model.size_bytes, None).1;
            (fit.verdict, too_slow_here(model.file_name(), context.budget.kind))
        })
    } else {
        ready.into_iter().next()
    }?;
    let models_dir = &crate::fs::get_paths().models;
    let mmproj = best.mmproj?;
    Some(VlmPair {
        model_path: best.path,
        mmproj_path: models_dir.join(&mmproj),
        model: best.relative,
        mmproj,
        pinned: false,
        tuned: best.tuned,
    })
}

/// The pair pinned in `models.yml`, when both files are installed.
fn pinned_vlm_pair() -> Option<VlmPair> {
    let config = crate::fs::get_models_config();
    if !config.vlm_overridden() {
        return None;
    }
    let vlm = config.resolve().vlm;
    let models_dir = &crate::fs::get_paths().models;
    let model_path = crate::fs::stored_path::resolve(&vlm.model_path, models_dir);
    let mmproj_path = crate::fs::stored_path::resolve(&vlm.mmproj_path, models_dir);
    (model_path.exists() && mmproj_path.exists()).then(|| VlmPair {
        model: vlm.model_path,
        mmproj: vlm.mmproj_path,
        model_path,
        mmproj_path,
        pinned: true,
        tuned: false,
    })
}

/// The pair image analysis uses right now, or `None` when none is installed.
pub fn effective_vlm_pair() -> Option<VlmPair> {
    pinned_vlm_pair().or_else(automatic_vlm_pair)
}

/// Installed models worth offering for image analysis, best first: they run
/// here, and only their image reader (if anything) is left to download.
/// `larger_tier_fits`: this machine runs more than the smallest tier, so an
/// installed smallest-tier model must not stand in the way of a better one.
pub fn reusable_models(
    models: Vec<(LocalVisionModel, FitVerdict, bool)>,
    larger_tier_fits: bool,
) -> Vec<LocalVisionModel> {
    let smallest_tier = registry::VLM_TIERS[0].repo;
    let mut usable: Vec<_> = models
        .into_iter()
        .filter(|(_, verdict, too_slow)| {
            !too_slow && matches!(verdict, FitVerdict::Fits | FitVerdict::FitsSpill)
        })
        .filter(|(model, ..)| {
            !(larger_tier_fits && model.repo().as_deref() == Some(smallest_tier))
        })
        .collect();
    usable.sort_by_key(|(model, verdict, _)| {
        (!model.tuned, *verdict != FitVerdict::Fits, Reverse(model.size_bytes))
    });
    usable.into_iter().map(|(model, ..)| model).collect()
}

/// Every installed model with its fit at the analysis topology and whether
/// it is too slow here.
pub fn local_models_with_fit() -> Vec<(LocalVisionModel, FitEstimate, bool)> {
    let models = local_models();
    if models.is_empty() {
        return Vec::new();
    }
    let context = LocalFitContext::new(VLM_N_PARALLEL, VLM_CTX);
    models
        .into_iter()
        .map(|model| {
            let fit = context.assess(&model.path, model.size_bytes, None).1;
            let too_slow = too_slow_here(model.file_name(), context.budget.kind);
            (model, fit, too_slow)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1_000_000_000;

    fn model(relative: &str, gb: u64, tuned: bool) -> LocalVisionModel {
        LocalVisionModel {
            relative: relative.into(),
            path: PathBuf::from("/nowhere").join(relative),
            size_bytes: gb * GB,
            tuned,
            mmproj: Some(format!("mmproj-{relative}")),
        }
    }

    fn e4b() -> LocalVisionModel {
        model(registry::VLM_MODEL_PATH, 5, true)
    }
    fn big() -> LocalVisionModel {
        model("gemma-4-26B-A4B-it-UD-Q6_K_XL.gguf", 22, true)
    }
    fn dense() -> LocalVisionModel {
        model("gemma-4-31B-it-Q5_K_M.gguf", 24, true)
    }
    fn qwen() -> LocalVisionModel {
        model("Qwen3.8-27B-Q4_K_M.gguf", 17, false)
    }

    fn pick(models: Vec<LocalVisionModel>, verdict: impl Fn(&str) -> FitVerdict) -> String {
        best_pair(models, |m| (verdict(m.file_name()), false)).unwrap().relative
    }

    #[test]
    fn the_26b_chat_model_beats_an_installed_e4b_when_both_fit() {
        assert_eq!(pick(vec![e4b(), big()], |_| FitVerdict::Fits), big().relative);
    }

    #[test]
    fn e4b_is_used_when_the_26b_does_not_fit() {
        let verdict =
            |name: &str| if name.contains("26B") { FitVerdict::WontFit } else { FitVerdict::Fits };
        assert_eq!(pick(vec![big(), e4b()], verdict), e4b().relative);
    }

    #[test]
    fn the_dense_31b_is_skipped_on_rtx_spark_only() {
        use crate::llm::hardware::BudgetKind;
        let on = |kind| {
            best_pair(vec![big(), dense()], |m| {
                (FitVerdict::Fits, too_slow_here(m.file_name(), kind))
            })
            .unwrap()
            .relative
        };
        assert_eq!(on(BudgetKind::NvidiaUnified), big().relative);
        assert_eq!(on(BudgetKind::NvidiaDedicated), dense().relative);
    }

    #[test]
    fn another_family_never_displaces_gemma_but_works_alone() {
        assert_eq!(pick(vec![qwen(), e4b()], |_| FitVerdict::Fits), e4b().relative);
        assert_eq!(pick(vec![qwen()], |_| FitVerdict::Fits), qwen().relative);
    }

    #[test]
    fn a_model_without_its_reader_is_not_a_pair() {
        let bare = LocalVisionModel { mmproj: None, ..big() };
        assert_eq!(pick(vec![bare, e4b()], |_| FitVerdict::Fits), e4b().relative);
    }

    #[test]
    fn an_unknown_machine_keeps_the_app_default() {
        assert_eq!(pick(vec![big(), e4b()], |_| FitVerdict::Unknown), e4b().relative);
    }

    #[test]
    fn readers_are_matched_by_metadata_and_retired_files_are_ignored() {
        let chat = |arch: &str, width| GgufIdentity {
            architecture: Some(arch.into()),
            embedding_length: Some(width),
            block_count: Some(30),
            ..Default::default()
        };
        let reader = |kind: &str, width| GgufIdentity {
            architecture: Some("clip".into()),
            projector_type: Some(kind.into()),
            projection_dim: Some(width),
            ..Default::default()
        };
        let file = |name: &str, size, id| (name.to_string(), PathBuf::from(name), size, id);
        let old = &registry::RETIRED_VLM_DEFAULTS[0];
        let models = match_readers(vec![
            file("big.gguf", 22, chat("gemma4", 2816)),
            file("bare.gguf", 9, chat("gemma4", 3840)),
            file("reader-f32.gguf", 3, reader("gemma4v", 2816)),
            file("reader-f16.gguf", 1, reader("gemma4v", 2816)),
            file(old.model_path, 3, chat("qwen3vl", 2560)),
            file(old.mmproj_path, 1, reader("qwen3vl_merger", 2560)),
        ]);
        let found: Vec<_> =
            models.iter().map(|m| (m.relative.as_str(), m.mmproj.as_deref())).collect();
        assert_eq!(found, vec![("big.gguf", Some("reader-f16.gguf")), ("bare.gguf", None)]);
        assert!(models[0].tuned);
    }

    #[test]
    fn a_hand_copied_file_is_traced_to_its_repo_by_name() {
        assert_eq!(
            repo_from_filename("gemma-4-26B-A4B-it-UD-Q6_K_XL.gguf").as_deref(),
            Some("unsloth/gemma-4-26B-A4B-it-GGUF")
        );
        assert_eq!(repo_from_filename("Qwen3.8-27B-Q4_K_M.gguf"), None);
    }

    #[test]
    fn a_downloaded_file_is_traced_to_its_repo_by_stamp() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("renamed.gguf");
        std::fs::write(
            crate::analysis::download_storage::stamp_path(&path),
            r#"{"url":"https://huggingface.co/org/vision-GGUF/resolve/main/vision-Q5.gguf"}"#,
        )
        .unwrap();
        let local = LocalVisionModel { path, ..model("renamed.gguf", 5, false) };
        assert_eq!(local.repo().as_deref(), Some("org/vision-GGUF"));
    }

    #[test]
    fn an_installed_chat_model_is_offered_unless_it_is_too_small_for_the_machine() {
        let names = |models: Vec<LocalVisionModel>, larger| -> Vec<String> {
            let judged = models.into_iter().map(|m| (m, FitVerdict::Fits, false)).collect();
            reusable_models(judged, larger).into_iter().map(|m| m.relative).collect()
        };
        assert_eq!(names(vec![e4b(), big()], true), vec![big().relative]);
        assert!(names(vec![e4b()], true).is_empty(), "the 26B is offered instead");
        assert_eq!(names(vec![e4b()], false), vec![e4b().relative]);
        assert_eq!(names(vec![qwen()], true), vec![qwen().relative]);

        let too_big = vec![(big(), FitVerdict::WontFit, false), (dense(), FitVerdict::Fits, true)];
        assert!(reusable_models(too_big, true).is_empty());
    }
}
