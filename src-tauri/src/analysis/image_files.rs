//! The quick, local half of image indexing: which image file holds which
//! content.
//!
//! `userdata/cache/image_files/<folder>.json` remembers, per image, its size
//! and modified time and the content hash they stood for, so opening a story
//! doesn't read every photo again. Nothing here is slow to rebuild: a missing
//! or damaged file costs one read of each image, never a model run. That is
//! why it stays on the player's PC while `image_vectors.bin` ships with the
//! folder. File times mean nothing on another machine.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::image_vectors_file::ContentHash;
use crate::fs::stored_path::{is_absolute_anywhere, same_file_stamp};
use crate::fs::AppPaths;

const VERSION: u32 = 1;

/// Content hashes as hex, so the file can be read by a person.
mod hex {
    use super::ContentHash;
    use serde::{de::Error, Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(hash: &ContentHash, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&hash.iter().map(|b| format!("{b:02x}")).collect::<String>())
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<ContentHash, D::Error> {
        let text = String::deserialize(d)?;
        if text.len() != 32 || !text.is_ascii() {
            return Err(D::Error::custom("expected 32 hex digits"));
        }
        let mut out = [0u8; 16];
        for (i, byte) in out.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).map_err(D::Error::custom)?;
        }
        Ok(out)
    }
}

/// A file's content hash and the size and time it was read at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stamped {
    pub size: u64,
    pub mtime: i64,
    #[serde(with = "hex")]
    pub hash: ContentHash,
}

impl Stamped {
    /// The hash, if the file still has this size and time.
    pub fn hash_if_unchanged(&self, size: u64, mtime: i64) -> Option<ContentHash> {
        same_file_stamp((self.size, self.mtime), (size, mtime)).then_some(self.hash)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageFile {
    #[serde(flatten)]
    pub image: Stamped,
    /// The same-name `.txt`; its hash is of the text that gets embedded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<Stamped>,
}

/// An image the model could not embed. Retried a bounded number of times while
/// its content stays the same.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FailedImage {
    #[serde(with = "hex")]
    pub hash: ContentHash,
    pub attempts: u8,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageFiles {
    version: u32,
    /// The image model the failures belong to; another model tries them again.
    #[serde(default)]
    pub failed_with: u64,
    /// Keyed by folder-relative path.
    #[serde(default)]
    pub files: BTreeMap<String, ImageFile>,
    #[serde(default)]
    pub failed: BTreeMap<String, FailedImage>,
}

impl Default for ImageFiles {
    fn default() -> Self {
        Self { version: VERSION, failed_with: 0, files: BTreeMap::new(), failed: BTreeMap::new() }
    }
}

impl ImageFiles {
    /// Missing, damaged or another version: start empty (images are re-read).
    pub fn load(path: &Path) -> Self {
        std::fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Self>(&bytes).ok())
            .filter(|f| f.version == VERSION)
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        let json = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        crate::fs::write_atomic(path, &json).map_err(|e| format!("write {}: {e}", path.display()))
    }
}

/// Where a content folder's details live. `None` for a folder outside the user
/// folder: its images are simply read again each time.
pub fn details_path(paths: &AppPaths, folder: &Path) -> Option<PathBuf> {
    let stored = paths.store_content_path(folder);
    let inside = !stored.is_empty()
        && !is_absolute_anywhere(&stored)
        && Path::new(&stored).components().all(|c| matches!(c, Component::Normal(_)));
    inside.then(|| paths.userdata.join("cache/image_files").join(format!("{}.json", stored.trim_end_matches('/'))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_and_starts_empty_when_damaged() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cache/image_files/characters/sarah.json");
        assert_eq!(ImageFiles::load(&path), ImageFiles::default());
        let stamp = Stamped { size: 10, mtime: 20, hash: [0xab; 16] };
        let mut files = ImageFiles { failed_with: u64::MAX, ..Default::default() };
        files.files.insert("outfit/a.jpg".into(), ImageFile { image: stamp, caption: Some(stamp) });
        files.files.insert("b.jpg".into(), ImageFile { image: stamp, caption: None });
        files.failed.insert("c.jpg".into(), FailedImage { hash: [1; 16], attempts: 2, reason: "decode".into() });
        files.save(&path).unwrap();
        assert_eq!(ImageFiles::load(&path), files);
        std::fs::write(&path, b"{ not json").unwrap();
        assert_eq!(ImageFiles::load(&path), ImageFiles::default());
    }

    #[test]
    fn details_sit_in_userdata_and_never_for_outside_folders() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let paths = AppPaths {
            content_root: root.clone(),
            characters: root.join("characters"),
            stories: root.join("stories"),
            models: root.join("models"),
            userdata: root.join("userdata"),
            is_dev: false,
            is_portable: false,
            default_root: root.clone(),
            is_redirected: false,
        };
        let cache = root.join("userdata/cache/image_files");
        assert_eq!(details_path(&paths, &root.join("characters/sarah")), Some(cache.join("characters/sarah.json")));
        assert_eq!(
            details_path(&paths, &root.join("stories/demo/characters/bob")),
            Some(cache.join("stories/demo/characters/bob.json"))
        );
        assert_eq!(details_path(&paths, tempfile::tempdir().unwrap().path()), None);
        assert_eq!(details_path(&paths, &root), None);
        assert_eq!(details_path(&paths, Path::new("../elsewhere")), None);
    }
}
