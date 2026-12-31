//! Bundled default-content seeding.
//!
//! Copies bundled default content (showcase story + its media/, the sample
//! stories — `_coach_workout` with its own cast, Reyes Mendez — and the
//! shipped library characters aria_vale_base and sarah_baker_base with their
//! images) into the production data
//! directory. These are app-managed reference/demo files, so they are
//! refreshed to match the build. The first launch of a new build, or of a new
//! user folder, copies everything: **if the on-disk copy differs from
//! the bundled version it is overwritten, without a backup.** Later launches
//! of the same build open no bundled file: [`bundle_stamp`] matches the saved
//! `userdata/cache/seeded_build.txt`, and only a seeded folder that has gone
//! missing is copied again. The `_` prefix
//! on the sample stories (`_showcase`, `_sarah_street_corner`, `_debrief`,
//! `_coach_workout`) marks them as app-managed; the shipped characters
//! (`aria_vale_base`, `sarah_baker_base`) carry no prefix but are
//! refreshed the same way. Edits made in
//! place to any of these files are lost at the next app update — to modify one,
//! copy it to a new name first. (Documented for players in USER_GUIDE.md
//! "Your User Folder".) This keeps the gallery in sync with the engine — otherwise
//! a stale copy frozen by an earlier install (e.g. one predating an Ink-syntax
//! fix) would fail to compile against the current toolchain. Extra files the
//! user adds beside the samples are never touched. Skipped entirely in dev
//! and portable modes since content is
//! already on disk next to the project or executable.
//!
//! Characters and sample stories are seeded before the window opens, because
//! the launcher lists them. The authoring kit and the rules files are seeded
//! on a background thread: for a few seconds after a first launch the kit
//! folder can be incomplete. Both parts log their time to `app.log`.
//!
//! `image_vectors.bin` is merged, not overwritten: it also holds the vectors
//! of photos the player added, which are slow to make. The shipped vector
//! wins for an image both have
//! (`analysis::image_vectors_file::merge_shipped`).
//!
//! One deliberate exception to refresh-on-launch: the coding-harness rules
//! files (`.clinerules` / `.roorules` / `AGENTS.md`) at the content root are
//! seeded only when missing. They are the user's harness configuration — users
//! extend them with their own rules, and cannot "copy to a new name" because
//! harnesses look up those exact filenames.

use std::path::Path;
use std::time::Instant;

use tauri::Manager;

use super::paths::get_paths;
use crate::analysis::image_vectors_file::{merge_shipped, VECTORS_FILENAME};

pub fn seed_default_content(app: &tauri::App) {
    let paths = get_paths();

    // Dev and portable modes read from the project/exe directory — nothing to seed.
    if paths.is_dev || paths.is_portable {
        return;
    }

    let resource_dir = match app.path().resource_dir() {
        Ok(dir) => dir,
        Err(e) => {
            eprintln!("seed: could not locate resource dir: {e}");
            return;
        }
    };
    let started = Instant::now();

    // Has this build already been copied into this user folder? Then no
    // bundled file is opened: only a folder that has gone missing is restored.
    let stamp = bundle_stamp(&resource_dir);
    let stamp_path = paths.userdata.join("cache").join(STAMP_FILENAME);
    let current = stamp_is_current(&stamp_path, &stamp);
    let mut ok = true;

    // Shipped library characters ("base" characters — the `_base` suffix is
    // the folder-id convention `first_last_<suffix>`): the whole bundled
    // folder (TOML plus any images and captions it ships). Only bundled files
    // are walked, so the player's own images and `memories/` in that folder
    // are never touched. Sarah Baker is the default cast of the two sample
    // stories below; Aria Vale is the annotated reference character. Reyes
    // Mendez is NOT here: he is `_coach_workout`'s own cast
    // (`stories/_coach_workout/characters/reyes_mendez_coach/`), seeded with
    // that story below, and reaches the library only by promotion.
    for character in SEEDED_CHARACTERS {
        ok &= seed_if_needed(
            current,
            &resource_dir.join("characters").join(character),
            &paths.characters.join(character),
        );
    }

    // The editor schema the character files' `#:schema` first line points at —
    // seeded next to them so hand-editing gets validation out of the box.
    ok &= seed_if_needed(
        current,
        &resource_dir.join(SEEDED_SCHEMA),
        &paths.characters.join("character.schema.json"),
    );

    // The showcase ships an ink file plus a media/ folder. Seed the whole tree so
    // the media-wing exhibits have their assets. Only bundled files are walked, so
    // the story's play data (its `memories/` folder: story.mv2, stats.yaml) and
    // each cast member's own `memories/` are untouched.
    //
    // The other sample stories: one per story shape the authoring kit teaches (linear,
    // open chat), plus the coach workout (a set loop driven by LLM decisions
    // and the coach's exercise outfits; its `characters/` cast folder is
    // seeded with it). The `_` prefix marks a shipped
    // sample: the launcher shows samples only under "All", and the kit tells
    // assistants they are known-good.
    for sample in SEEDED_STORIES {
        ok &= seed_if_needed(
            current,
            &resource_dir.join("stories").join(sample),
            &paths.stories.join(sample),
        );
    }

    log::info!(
        "seed: characters and sample stories in {} ms ({})",
        started.elapsed().as_millis(),
        if current { "already copied from this build" } else { "new build or new user folder" }
    );

    // The authoring kit is seeded on its own thread: nothing the app shows at
    // startup reads it, and it is the slow part. Its 400 small files (the
    // offline site is HTML and JavaScript) are each checked by the virus
    // scanner on Windows; a first launch measured 14 s for the site against
    // 1 s for everything above, all of it before the window appeared.
    let content_root = paths.content_root.clone();
    let spawned = std::thread::Builder::new()
        .name("seed-authoring-kit".into())
        .spawn(move || {
            let started = Instant::now();
            ok &= seed_authoring_kit(&resource_dir, &content_root, current);
            log::info!("seed: authoring kit in {} ms", started.elapsed().as_millis());
            // The stamp is written last and only after a full copy with no
            // error, so a launch that was cut short or failed copies again.
            if !current && ok {
                write_stamp(&stamp_path, &stamp);
            }
        });
    if let Err(e) = spawned {
        eprintln!("seed: could not start the authoring kit thread: {e}");
    }
}

/// The bundled folders and files that are copied into the user folder, as
/// paths inside the app's resources. [`bundle_stamp`] covers exactly these.
const SEEDED_CHARACTERS: [&str; 2] = ["aria_vale_base", "sarah_baker_base"];
const SEEDED_STORIES: [&str; 4] = ["_showcase", "_sarah_street_corner", "_debrief", "_coach_workout"];
const SEEDED_SCHEMA: &str = "characters/character.schema.json";
const SEEDED_KIT: [&str; 2] = ["authoring-kit/docs", "authoring-kit/book"];

/// Holds the [`bundle_stamp`] of the build whose content was last copied in
/// full. It lives in the user folder (`userdata/cache/`), so a new or emptied
/// user folder is filled again. Deleting it makes the next launch copy again.
const STAMP_FILENAME: &str = "seeded_build.txt";

/// What this build ships, as one line: the app version, then the count, the
/// total size and a hash of the path and size of every bundled file that
/// seeding copies. It is made from directory listings only: no bundled file
/// is opened, which is what makes an unchanged launch fast. Two builds of the
/// same version whose files all keep their sizes get the same stamp.
fn bundle_stamp(resource_dir: &Path) -> String {
    let mut files: Vec<(String, u64)> = Vec::new();
    let characters = SEEDED_CHARACTERS.iter().map(|c| format!("characters/{c}"));
    let stories = SEEDED_STORIES.iter().map(|s| format!("stories/{s}"));
    let rest = [SEEDED_SCHEMA].into_iter().chain(SEEDED_KIT).map(String::from);
    for root in characters.chain(stories).chain(rest) {
        list_bundled(&resource_dir.join(&root), &root, &mut files);
    }
    files.sort();

    // FNV-1a, 64-bit: the stamp must mean the same in every build of the app.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut total: u64 = 0;
    for (path, size) in &files {
        for byte in path.bytes().chain([0]).chain(size.to_le_bytes()) {
            hash = (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
        }
        total += size;
    }
    format!(
        "{} {} files {} bytes {:016x}",
        env!("CARGO_PKG_VERSION"),
        files.len(),
        total,
        hash
    )
}

/// Add `src` (a bundled file, or every file under a bundled folder) to `out`
/// as `(path inside the resources, size)`.
fn list_bundled(src: &Path, rel: &str, out: &mut Vec<(String, u64)>) {
    let entries = match std::fs::read_dir(src) {
        Ok(entries) => entries,
        Err(_) => {
            if let Ok(meta) = std::fs::metadata(src) {
                if meta.is_file() {
                    out.push((rel.to_string(), meta.len()));
                }
            }
            return;
        }
    };
    for entry in entries.flatten() {
        let child = format!("{rel}/{}", entry.file_name().to_string_lossy());
        match entry.metadata() {
            Ok(meta) if meta.is_dir() => list_bundled(&entry.path(), &child, out),
            Ok(meta) => out.push((child, meta.len())),
            Err(e) => eprintln!("seed: could not stat {:?}: {e}", entry.path()),
        }
    }
}

fn stamp_is_current(stamp_path: &Path, stamp: &str) -> bool {
    std::fs::read_to_string(stamp_path).is_ok_and(|saved| saved.trim() == stamp)
}

fn write_stamp(stamp_path: &Path, stamp: &str) {
    let written = stamp_path
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|_| std::fs::write(stamp_path, format!("{stamp}\n")));
    if let Err(e) = written {
        eprintln!("seed: could not write {:?}: {e}", stamp_path);
    }
}

/// Copy one bundled folder or file, unless this build was already copied
/// (`current`) and the copy is still there. Returns false when a copy failed.
fn seed_if_needed(current: bool, src: &Path, dst: &Path) -> bool {
    if current && dst.exists() {
        return true;
    }
    if src.is_dir() {
        seed_dir(src, dst)
    } else {
        seed_file(src, dst)
    }
}

/// Seed the authoring kit and the coding-harness rules files. Runs off the
/// main thread (see [`seed_default_content`]). Returns false when a copy
/// failed.
fn seed_authoring_kit(resource_dir: &Path, content_root: &Path, current: bool) -> bool {
    // The authoring kit: raw Markdown docs (what a local LLM reads) and the
    // pre-built offline site (book/index.html — double-click to browse/search).
    // Users point their coding assistant at this folder; the "Reveal
    // Documentation" button in Settings opens it.
    let kit_dst = content_root.join("authoring-kit");
    let mut ok = true;
    for (src, name) in SEEDED_KIT.iter().zip(["docs", "book"]) {
        ok &= seed_if_needed(current, &resource_dir.join(src), &kit_dst.join(name));
    }
    seed_check_shims(&kit_dst);

    // Coding-harness rules files at the content root, so opening the folder in
    // VS Code gives Cline/Roo-family assistants the authoring contract with no
    // setup. The content is AGENT_INSTRUCTIONS.md verbatim (its paths are
    // written relative to the content root). Seeded only when missing — see
    // the module doc.
    seed_rules_files(
        &resource_dir.join("authoring-kit/docs/AGENT_INSTRUCTIONS.md"),
        content_root,
    );
    ok
}

/// File names coding harnesses auto-load from the root of an opened workspace.
const RULES_FILENAMES: [&str; 3] = [".clinerules", ".roorules", "AGENTS.md"];

/// Seed `.clinerules` / `.roorules` / `AGENTS.md` at `root` from the bundled
/// agent instructions, creating each only if it does not exist yet (never
/// refreshed: these are user-owned harness config once on disk).
fn seed_rules_files(src: &Path, root: &Path) {
    if RULES_FILENAMES.iter().all(|name| root.join(name).exists()) {
        return;
    }
    let bundled = match std::fs::read(src) {
        Ok(bytes) => bytes,
        Err(e) => {
            eprintln!("seed: could not read bundled {:?}: {e}", src);
            return;
        }
    };
    for name in RULES_FILENAMES {
        let dst = root.join(name);
        if dst.exists() {
            continue;
        }
        if let Err(e) = std::fs::write(&dst, &bundled) {
            eprintln!("seed: could not write {:?}: {e}", dst);
        }
    }
}

/// Write the platform's checker wrapper into the kit folder so an agent
/// (or a user) can run `./check.sh story.ink --strict` (`check.cmd` on
/// Windows) without knowing the installed app path. Generated at seed time
/// with the CURRENT executable path baked in, so they survive the app being
/// installed anywhere. Only the native shim is written — a `.sh` file on
/// Windows (or a `.cmd` on macOS/Linux) is clutter that can't run.
fn seed_check_shims(kit_dst: &Path) {
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => {
            eprintln!("seed: could not resolve current exe for check shims: {e}");
            return;
        }
    };
    let exe_str = exe.to_string_lossy();

    if let Err(e) = std::fs::create_dir_all(kit_dst) {
        eprintln!("seed: could not create {:?}: {e}", kit_dst);
        return;
    }

    #[cfg(not(windows))]
    {
        let sh = format!(
            "#!/bin/sh\n# Agentic Ink story checker — wraps the installed app's CLI mode.\n# Usage: ./check.sh story.ink [--strict] [--json]\nexec \"{exe_str}\" check \"$@\"\n"
        );
        let sh_path = kit_dst.join("check.sh");
        write_if_changed(&sh_path, &sh);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&sh_path, std::fs::Permissions::from_mode(0o755));
        }
    }

    #[cfg(windows)]
    {
        let cmd = format!(
            "@echo off\r\nrem Agentic Ink story checker — wraps the installed app's CLI mode.\r\nrem Usage: check.cmd story.ink [--strict] [--json]\r\n\"{exe_str}\" check %*\r\n"
        );
        let cmd_path = kit_dst.join("check.cmd");
        write_if_changed(&cmd_path, &cmd);
    }
}

/// Write a generated text file unless it already holds `content`: a launch
/// that changes nothing writes nothing.
fn write_if_changed(path: &Path, content: &str) {
    if std::fs::read_to_string(path).is_ok_and(|existing| existing == content) {
        return;
    }
    if let Err(e) = std::fs::write(path, content) {
        eprintln!("seed: could not write {:?}: {e}", path);
    }
}

/// Recursively seed every file under `src_dir` into `dst_dir`, refreshing each to
/// match the build (see [`seed_file`]). Files on disk that are not present in the
/// bundle are never visited, so user/runtime content alongside the defaults is
/// preserved. Returns false when any file could not be copied.
fn seed_dir(src_dir: &Path, dst_dir: &Path) -> bool {
    let entries = match std::fs::read_dir(src_dir) {
        Ok(entries) => entries,
        Err(e) => {
            eprintln!("seed: could not read bundled dir {:?}: {e}", src_dir);
            return false;
        }
    };
    let mut ok = true;
    for entry in entries.flatten() {
        let src = entry.path();
        let dst = dst_dir.join(entry.file_name());
        ok &= match entry.file_type() {
            Ok(ft) if ft.is_dir() => seed_dir(&src, &dst),
            Ok(_) if entry.file_name() == VECTORS_FILENAME => match merge_shipped(&src, &dst) {
                Ok(_) => true,
                Err(e) => {
                    eprintln!("seed: could not update {:?}: {e}", dst);
                    false
                }
            },
            Ok(_) => seed_file(&src, &dst),
            Err(e) => {
                eprintln!("seed: could not stat {:?}: {e}", src);
                false
            }
        };
    }
    ok
}

/// Copy a bundled default from `src` to `dst`, refreshing it to match the build.
///
/// If `dst` already holds the bundled content byte-for-byte, nothing is written.
/// Otherwise `dst` is created/overwritten so app-managed defaults never go stale.
/// Returns false when the copy failed.
fn seed_file(src: &Path, dst: &Path) -> bool {
    let bundled = match std::fs::read(src) {
        Ok(bytes) => bytes,
        Err(e) => {
            eprintln!("seed: could not read bundled {:?}: {e}", src);
            return false;
        }
    };

    // Skip the write when the on-disk copy already matches the build.
    if let Ok(existing) = std::fs::read(dst) {
        if existing == bundled {
            return true;
        }
    }

    if let Some(parent) = dst.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            eprintln!("seed: could not create {:?}: {e}", parent);
            return false;
        }
    }
    if let Err(e) = std::fs::write(dst, &bundled) {
        eprintln!("seed: could not write {:?} → {:?}: {e}", src, dst);
        return false;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::{seed_dir, seed_file, seed_rules_files, RULES_FILENAMES};
    use std::fs;

    fn unique_dir(tag: &str) -> std::path::PathBuf {
        // Avoid Date/rand (unavailable in some sandboxes); the test tag + pid is
        // enough to keep parallel test runs from colliding.
        let dir = std::env::temp_dir().join(format!("seed_test_{tag}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn seeds_when_missing() {
        let dir = unique_dir("missing");
        let src = dir.join("src.ink");
        let dst = dir.join("nested/dst.ink");
        fs::write(&src, b"bundled").unwrap();

        seed_file(&src, &dst);

        assert_eq!(fs::read(&dst).unwrap(), b"bundled");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn refreshes_stale_copy() {
        let dir = unique_dir("stale");
        let src = dir.join("src.ink");
        let dst = dir.join("dst.ink");
        fs::write(&src, b"new version").unwrap();
        fs::write(&dst, b"old stale version").unwrap();

        seed_file(&src, &dst);

        assert_eq!(fs::read(&dst).unwrap(), b"new version");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn leaves_matching_copy_untouched() {
        let dir = unique_dir("match");
        let src = dir.join("src.ink");
        let dst = dir.join("dst.ink");
        fs::write(&src, b"same").unwrap();
        fs::write(&dst, b"same").unwrap();

        seed_file(&src, &dst);

        assert_eq!(fs::read(&dst).unwrap(), b"same");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn image_vectors_are_merged_not_overwritten() {
        use crate::analysis::image_vectors_file::{append, encode_row, VectorKey, VectorKind, VECTORS_FILENAME};
        let dir = unique_dir("vectors");
        let (src, dst) = (dir.join("bundle"), dir.join("installed"));
        fs::create_dir_all(&src).unwrap();
        let row = |id: u8| encode_row(&VectorKey { kind: VectorKind::Image, hash: [id; 16], signature: 1 }, &[1.0, 0.0]);
        append(&src.join(VECTORS_FILENAME), &row(1)).unwrap();
        seed_dir(&src, &dst);
        append(&dst.join(VECTORS_FILENAME), &row(2)).unwrap(); // the player's photo
        let with_player = fs::read(dst.join(VECTORS_FILENAME)).unwrap();
        seed_dir(&src, &dst);
        assert_eq!(fs::read(dst.join(VECTORS_FILENAME)).unwrap(), with_player);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rules_files_seed_all_three_when_missing() {
        let dir = unique_dir("rules_missing");
        let src = dir.join("AGENT_INSTRUCTIONS.md");
        fs::write(&src, b"the contract").unwrap();

        seed_rules_files(&src, &dir);

        for name in RULES_FILENAMES {
            assert_eq!(fs::read(dir.join(name)).unwrap(), b"the contract");
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn authoring_kit_seeds_docs_site_shim_and_rules() {
        let dir = unique_dir("kit");
        let (bundle, root) = (dir.join("bundle"), dir.join("user"));
        fs::create_dir_all(bundle.join("authoring-kit/docs")).unwrap();
        fs::create_dir_all(bundle.join("authoring-kit/book/reference")).unwrap();
        fs::write(bundle.join("authoring-kit/docs/AGENT_INSTRUCTIONS.md"), b"the contract").unwrap();
        fs::write(bundle.join("authoring-kit/book/reference/tags.html"), b"<html>").unwrap();
        fs::create_dir_all(&root).unwrap();

        assert!(super::seed_authoring_kit(&bundle, &root, false));

        let kit = root.join("authoring-kit");
        assert_eq!(fs::read(kit.join("docs/AGENT_INSTRUCTIONS.md")).unwrap(), b"the contract");
        assert_eq!(fs::read(kit.join("book/reference/tags.html")).unwrap(), b"<html>");
        let shim = if cfg!(windows) { "check.cmd" } else { "check.sh" };
        assert!(kit.join(shim).is_file());
        for name in RULES_FILENAMES {
            assert_eq!(fs::read(root.join(name)).unwrap(), b"the contract");
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    /// A small bundle laid out like the app's resources.
    fn make_bundle(root: &std::path::Path) {
        fs::create_dir_all(root.join("stories/_showcase/media")).unwrap();
        fs::write(root.join("stories/_showcase/_showcase.ink"), b"ink v1").unwrap();
        fs::write(root.join("stories/_showcase/media/photo.jpg"), b"img").unwrap();
        fs::create_dir_all(root.join("characters")).unwrap();
        fs::write(root.join("characters/character.schema.json"), b"{}").unwrap();
        fs::create_dir_all(root.join("authoring-kit/docs")).unwrap();
        fs::write(root.join("authoring-kit/docs/START_HERE.md"), b"start").unwrap();
    }

    #[test]
    fn stamp_follows_the_bundled_file_list_and_sizes() {
        let dir = unique_dir("stamp");
        make_bundle(&dir);
        let first = super::bundle_stamp(&dir);
        assert_eq!(first, super::bundle_stamp(&dir), "same bundle, same stamp");
        assert!(first.starts_with(concat!(env!("CARGO_PKG_VERSION"), " 4 files ")), "{first}");

        // A file outside the seeded folders is not part of the stamp.
        fs::write(dir.join("characters/unrelated.txt"), b"x").unwrap();
        assert_eq!(first, super::bundle_stamp(&dir));

        fs::write(dir.join("stories/_showcase/_showcase.ink"), b"ink v2, longer").unwrap();
        let resized = super::bundle_stamp(&dir);
        assert_ne!(first, resized, "a changed size changes the stamp");

        fs::write(dir.join("authoring-kit/docs/new.md"), b"").unwrap();
        assert_ne!(resized, super::bundle_stamp(&dir), "an added file changes the stamp");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn stamp_file_round_trips_and_a_missing_one_is_not_current() {
        let dir = unique_dir("stamp_file");
        let path = dir.join("userdata/cache").join(super::STAMP_FILENAME);
        assert!(!super::stamp_is_current(&path, "0.9.0 4 files 12 bytes abc"));
        super::write_stamp(&path, "0.9.0 4 files 12 bytes abc");
        assert!(super::stamp_is_current(&path, "0.9.0 4 files 12 bytes abc"));
        assert!(!super::stamp_is_current(&path, "0.9.1 4 files 12 bytes abc"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_already_copied_build_is_left_alone_but_a_missing_folder_comes_back() {
        let dir = unique_dir("current");
        let (bundle, user) = (dir.join("bundle"), dir.join("user"));
        make_bundle(&bundle);
        let (src, dst) = (bundle.join("stories/_showcase"), user.join("stories/_showcase"));

        // New build: copied.
        assert!(super::seed_if_needed(false, &src, &dst));
        assert_eq!(fs::read(dst.join("_showcase.ink")).unwrap(), b"ink v1");

        // Same build: an edit in place is not read or replaced.
        fs::write(dst.join("_showcase.ink"), b"edited by the player").unwrap();
        assert!(super::seed_if_needed(true, &src, &dst));
        assert_eq!(fs::read(dst.join("_showcase.ink")).unwrap(), b"edited by the player");

        // Same build, folder deleted: restored.
        fs::remove_dir_all(&dst).unwrap();
        assert!(super::seed_if_needed(true, &src, &dst));
        assert_eq!(fs::read(dst.join("media/photo.jpg")).unwrap(), b"img");

        // Next build: the edit is replaced.
        fs::write(dst.join("_showcase.ink"), b"edited by the player").unwrap();
        assert!(super::seed_if_needed(false, &src, &dst));
        assert_eq!(fs::read(dst.join("_showcase.ink")).unwrap(), b"ink v1");

        // A single bundled file works the same way.
        let schema_src = bundle.join(super::SEEDED_SCHEMA);
        let schema_dst = user.join("characters/character.schema.json");
        assert!(super::seed_if_needed(true, &schema_src, &schema_dst));
        assert_eq!(fs::read(&schema_dst).unwrap(), b"{}");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_failed_copy_is_reported() {
        let dir = unique_dir("failed");
        assert!(!super::seed_dir(&dir.join("no_such_bundle_folder"), &dir.join("out")));
        assert!(!super::seed_file(&dir.join("no_such_file"), &dir.join("out/file")));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rules_files_never_overwrite_user_copies() {
        let dir = unique_dir("rules_owned");
        let src = dir.join("AGENT_INSTRUCTIONS.md");
        fs::write(&src, b"new default").unwrap();
        // The user customized one and left the others absent.
        fs::write(dir.join(".clinerules"), b"my own rules").unwrap();

        seed_rules_files(&src, &dir);

        assert_eq!(fs::read(dir.join(".clinerules")).unwrap(), b"my own rules");
        assert_eq!(fs::read(dir.join(".roorules")).unwrap(), b"new default");
        assert_eq!(fs::read(dir.join("AGENTS.md")).unwrap(), b"new default");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn seeds_nested_tree_and_preserves_non_bundled_files() {
        let dir = unique_dir("tree");
        let src = dir.join("bundle");
        let dst = dir.join("ondisk");
        // Bundled tree: top-level file + a nested subdirectory.
        fs::create_dir_all(src.join("media/nature")).unwrap();
        fs::write(src.join("story.ink"), b"ink").unwrap();
        fs::write(src.join("media/photo.jpg"), b"img").unwrap();
        fs::write(src.join("media/nature/forest.jpg"), b"forest").unwrap();
        // On disk: play data has no bundle counterpart and must survive, in
        // the story's memories/ folder and at the root (an earlier layout).
        fs::create_dir_all(dst.join("memories")).unwrap();
        fs::write(dst.join("memories/stats.yaml"), b"times_played: 31").unwrap();
        fs::write(dst.join("memories/story.mv2"), b"log").unwrap();
        fs::write(dst.join("stats.yaml"), b"times_played: 30").unwrap();

        seed_dir(&src, &dst);

        assert_eq!(fs::read(dst.join("story.ink")).unwrap(), b"ink");
        assert_eq!(fs::read(dst.join("media/photo.jpg")).unwrap(), b"img");
        assert_eq!(fs::read(dst.join("media/nature/forest.jpg")).unwrap(), b"forest");
        // The non-bundled play data was left exactly as it was.
        assert_eq!(fs::read(dst.join("memories/stats.yaml")).unwrap(), b"times_played: 31");
        assert_eq!(fs::read(dst.join("memories/story.mv2")).unwrap(), b"log");
        assert_eq!(fs::read(dst.join("stats.yaml")).unwrap(), b"times_played: 30");
        fs::remove_dir_all(&dir).unwrap();
    }
}
