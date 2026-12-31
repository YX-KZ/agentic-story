//! The `image_vectors.bin` files that ship with our own characters and stories.
//!
//! The check runs in `cargo test` and needs no model: it fails when a shipped
//! image or caption was added or edited without updating its folder's file.
//! To update the files (needs the image-search and caption models):
//!
//!   cargo test --test shipped_image_vectors -- --ignored --nocapture
//!
//! Vectors that are still right are kept as they are. To remake all of them,
//! for example after a model change, delete the four files first, and do it on
//! one machine: rows made on different CPUs differ slightly.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

use agentic_story_lib::analysis::clip::{preprocess_image, ClipModel, IMAGE_ENCODE_REVISION};
use agentic_story_lib::analysis::format::sidecar_read_path;
use agentic_story_lib::analysis::image_vectors_file::{
    content_hash, encode_header, encode_row, read, scan, vectors_path, Contents, VectorKey, VectorKind,
};
use agentic_story_lib::analysis::media_index::{caption_of, discover_images, IndexModels, MediaIndex};
use agentic_story_lib::fs::{is_image, is_reserved_thumbnail};
use agentic_story_lib::memory::text_embed::{TextEmbedder, TEXT_ENCODE_REVISION};

const FOLDERS: [&str; 4] = [
    "characters/aria_vale_base",
    "characters/sarah_baker_base",
    "stories/_coach_workout/characters/reyes_mendez_coach",
    "stories/_showcase",
];

/// The default models the files were made with, and the code revisions that
/// go into these signatures. A change to either means remaking the files.
const IMAGE_MODEL: (u32, u64) = (2, 0xd7d8_2bc2_7462_a536);
const CAPTION_MODEL: (u32, u64) = (1, 0x3f9c_4c4d_1c25_d1a7);

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf()
}

/// What a folder's file must hold: key → where it comes from.
fn wanted(folder: &Path) -> BTreeMap<String, (VectorKey, PathBuf)> {
    let mut out = BTreeMap::new();
    for img in discover_images(folder) {
        let hash = content_hash(&std::fs::read(&img.path).unwrap());
        let key = VectorKey { kind: VectorKind::Image, hash, signature: IMAGE_MODEL.1 };
        out.insert(format!("{} (image)", img.rel), (key, img.path.clone()));
        let caption = sidecar_read_path(&img.path).and_then(|p| caption_of(&std::fs::read(p).unwrap()));
        let (hash, _) = caption.unwrap_or_else(|| panic!("{} has no caption", img.path.display()));
        let key = VectorKey { kind: VectorKind::Caption, hash, signature: CAPTION_MODEL.1 };
        out.insert(format!("{} (caption)", img.rel), (key, img.path));
    }
    out
}

const HOW: &str = "update it with: cargo test --test shipped_image_vectors -- --ignored --nocapture";

#[test]
fn shipped_vectors_match_the_shipped_images() {
    assert_eq!(
        (IMAGE_ENCODE_REVISION, TEXT_ENCODE_REVISION),
        (IMAGE_MODEL.0, CAPTION_MODEL.0),
        "the way vectors are made changed: remake the shipped files and update the constants above"
    );
    for name in FOLDERS {
        let folder = repo().join(name);
        let Contents::Usable(data) = read(&vectors_path(&folder)) else {
            panic!("{name}/image_vectors.bin is missing or unusable; {HOW}");
        };
        let rows = scan(&data);
        assert!(rows.report.gaps.is_empty() && rows.report.torn_from.is_none() && rows.superseded == 0, "{name}");
        let wanted = wanted(&folder);
        let missing: Vec<&String> =
            wanted.iter().filter(|(_, (key, _))| !rows.latest.contains_key(key)).map(|(what, _)| what).collect();
        assert!(missing.is_empty(), "{name}/image_vectors.bin lacks {missing:?}; {HOW}");
        let keys: HashSet<&VectorKey> = wanted.values().map(|(key, _)| key).collect();
        assert!(rows.latest.keys().all(|k| keys.contains(k)), "{name}/image_vectors.bin holds unused rows; {HOW}");
    }
}

/// A new sample with images must get a vector file too.
#[test]
fn every_bundled_image_is_covered_and_every_file_is_bundled() {
    let conf = std::fs::read_to_string(repo().join("src-tauri/tauri.release.conf.json")).unwrap();
    let conf: serde_json::Value = serde_json::from_str(&conf).unwrap();
    let resources = conf["bundle"]["resources"].as_object().unwrap();
    for name in FOLDERS {
        let file = format!("{name}/image_vectors.bin");
        assert_eq!(resources.get(&format!("../{file}")).and_then(|v| v.as_str()), Some(file.as_str()));
    }
    for source in resources.keys() {
        let source = source.trim_start_matches("../");
        let path = Path::new(source);
        let has_images = (is_image(path) && !is_reserved_thumbnail(source)) || !discover_images(&repo().join(path)).is_empty();
        let content = source.starts_with("stories/") || source.starts_with("characters/");
        if content && has_images {
            assert!(FOLDERS.iter().any(|f| source.starts_with(f)), "{source} is bundled without image vectors");
        }
    }
}

/// What a player gets: a copy with new file times and nothing remembered
/// about it. No image may need the model, and one added photo only itself.
#[test]
fn a_fresh_copy_needs_no_indexing_until_a_photo_is_added() {
    let models =
        IndexModels { dimension: 1152, image: IMAGE_MODEL.1, text: Some(CAPTION_MODEL.1), text_dimension: 384 };
    for name in FOLDERS {
        let source = repo().join(name);
        let tmp = tempfile::tempdir().unwrap();
        // `fs::write` rather than `fs::copy`, which would keep the file times.
        let put = |from: &Path, rel: &str| {
            let to = tmp.path().join(rel);
            std::fs::create_dir_all(to.parent().unwrap()).unwrap();
            std::fs::write(to, std::fs::read(from).unwrap()).unwrap();
        };
        put(&vectors_path(&source), "image_vectors.bin");
        let images = discover_images(&source);
        for img in &images {
            put(&img.path, &img.rel);
            let sidecar = sidecar_read_path(&img.path).unwrap();
            put(&sidecar, sidecar.strip_prefix(&source).unwrap().to_str().unwrap());
        }

        let (mut index, report) = MediaIndex::open(tmp.path(), None, models);
        assert!(report.refused.is_none() && report.set_aside.is_none(), "{name}");
        let found = index.reconcile(&discover_images(tmp.path()));
        assert_eq!((found.pending.len(), found.unreadable.len()), (0, 0), "{name}");
        assert_eq!((index.len(), index.text_rows()), (images.len(), images.len()), "{name}");

        std::fs::write(tmp.path().join("my_photo.png"), b"a player's own photo").unwrap();
        let found = index.reconcile(&discover_images(tmp.path()));
        let pending: Vec<&str> = found.pending.iter().map(|p| p.rel.as_str()).collect();
        assert_eq!(pending, ["my_photo.png"], "{name}");
    }
}

fn models_dir() -> PathBuf {
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_default();
    [repo().join("models"), Path::new(&home).join("Documents/AgenticStory/models")]
        .into_iter()
        .find(|d| d.join("analysis/siglip2-so400m/visual.onnx").exists())
        .expect("the image-search model isn't downloaded")
}

#[test]
#[ignore = "writes the shipped files; needs the models"]
fn update_shipped_vectors() {
    let models = models_dir();
    let clip = ClipModel::load(&models.join("analysis/siglip2-so400m")).unwrap();
    let mut embedder = TextEmbedder::from_registry(&models);
    let caption_signature = embedder.model_signature().expect("the caption model isn't downloaded");
    assert_eq!(
        (clip.model_signature(), caption_signature),
        (IMAGE_MODEL.1, CAPTION_MODEL.1),
        "not the default models (image {:#x}, caption {caption_signature:#x})",
        clip.model_signature()
    );
    for name in FOLDERS {
        let folder = repo().join(name);
        let tracked = std::process::Command::new("git")
            .args(["ls-files", "-z", "."])
            .current_dir(&folder)
            .output()
            .unwrap();
        let tracked = String::from_utf8_lossy(&tracked.stdout).into_owned();
        let tracked: HashSet<&str> = tracked.split('\0').collect();
        for img in discover_images(&folder) {
            assert!(tracked.contains(img.rel.as_str()), "{name}/{} is not in git: move it away first", img.rel);
        }

        let path = vectors_path(&folder);
        let old = match read(&path) {
            Contents::Usable(data) => data,
            Contents::Missing => encode_header().to_vec(),
            other => panic!("{}: {other:?}", path.display()),
        };
        let old_rows = scan(&old);
        let mut out = encode_header().to_vec();
        let mut done = HashSet::new();
        let mut made = 0;
        for (what, (key, image)) in wanted(&folder) {
            if !done.insert(key) {
                continue;
            }
            let vector = if let Some(range) = old_rows.latest.get(&key) {
                old[range.clone()].chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect()
            } else {
                made += 1;
                match key.kind {
                    VectorKind::Image => clip.encode_preprocessed(preprocess_image(&image).unwrap()).unwrap(),
                    VectorKind::Caption => {
                        let sidecar = std::fs::read(sidecar_read_path(&image).unwrap()).unwrap();
                        embedder.embed_text(&caption_of(&sidecar).unwrap().1).unwrap()
                    }
                }
            };
            assert!(vector.iter().all(|x| x.is_finite()), "{what}");
            out.extend_from_slice(&encode_row(&key, &vector));
        }
        if out != old {
            agentic_story_lib::fs::write_atomic(&path, &out).unwrap();
        }
        println!("{name}: {} vectors, {made} new, {} KB", done.len(), out.len() / 1024);
    }
}
