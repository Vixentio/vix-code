//! The voice helper's copy outside the app (macos.rs says why macOS needs one). This file knows two folders and nothing
//! of a recording: no words and no sound come here, so what it writes to disk is the helper's own program.

use std::collections::BTreeMap;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use uuid::Uuid;

pub(super) const HELPER: &str = "Vix Code Voice.app";
pub(super) const PROGRAM: &str = "Contents/MacOS/vix-code-voice";

/// Every file of a folder with its bytes, by its place in it. None for anything but plain files and folders.
fn contents(folder: &Path) -> Option<BTreeMap<PathBuf, Vec<u8>>> {
    fn read(folder: &Path, place: &Path, files: &mut BTreeMap<PathBuf, Vec<u8>>) -> Option<()> {
        for entry in std::fs::read_dir(folder).ok()? {
            let entry = entry.ok()?;
            let (kind, place) = (entry.file_type().ok()?, place.join(entry.file_name()));
            if kind.is_dir() {
                read(&entry.path(), &place, files)?;
            } else if kind.is_file() {
                files.insert(place, std::fs::read(entry.path()).ok()?);
            } else {
                return None;
            }
        }
        Some(())
    }
    if !std::fs::symlink_metadata(folder).ok()?.is_dir() {
        return None;
    }
    let mut files = BTreeMap::new();
    read(folder, Path::new(""), &mut files)?;
    Some(files)
}

/// The program of the copy in `folder`, made or made again when it isn't exactly `bundled`: the first time, after an
/// update, or when something changed it. The bytes are written anew, so a download's quarantine doesn't come along.
pub(super) fn installed(bundled: &Path, folder: &Path) -> Option<PathBuf> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap();
    let (ours, copy) = (contents(bundled)?, folder.join(HELPER));
    if contents(&copy).as_ref() != Some(&ours) {
        // Whole or not at all: it's made beside its place, then moved there.
        let work = folder.join(format!(".{}", Uuid::new_v4()));
        let replaced = replace(&ours, &work, &copy);
        let _ = std::fs::remove_dir_all(&work);
        replaced.ok()?;
    }
    Some(copy.join(PROGRAM))
}

fn replace(files: &BTreeMap<PathBuf, Vec<u8>>, work: &Path, copy: &Path) -> std::io::Result<()> {
    let new = work.join("new");
    for (place, bytes) in files {
        let file = new.join(place);
        std::fs::create_dir_all(file.parent().unwrap_or(&new))?;
        std::fs::write(&file, bytes)?;
        let mode = if place == Path::new(PROGRAM) { 0o755 } else { 0o644 };
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(mode))?;
    }
    if std::fs::symlink_metadata(copy).is_ok() {
        std::fs::rename(copy, work.join("old"))?;
    }
    std::fs::rename(&new, copy)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_copy_is_exact_and_made_again_when_it_isnt() {
        let work = std::env::temp_dir().join(format!("vix-voice-{}", Uuid::new_v4()));
        let (bundled, folder) = (work.join("Helpers").join(HELPER), work.join("Voice"));
        std::fs::create_dir_all(bundled.join("Contents/MacOS")).unwrap();
        std::fs::create_dir_all(bundled.join("Contents/_CodeSignature")).unwrap();
        std::fs::write(bundled.join(PROGRAM), "one").unwrap();
        std::fs::write(bundled.join("Contents/_CodeSignature/CodeResources"), "seal").unwrap();
        let program = installed(&bundled, &folder).unwrap();
        assert_eq!(program, folder.join(HELPER).join(PROGRAM));
        assert_eq!(contents(&folder.join(HELPER)), contents(&bundled));
        assert_eq!(std::fs::metadata(&program).unwrap().permissions().mode() & 0o777, 0o755);
        let made = std::fs::metadata(&program).unwrap().modified().unwrap();
        installed(&bundled, &folder).unwrap();
        assert_eq!(
            std::fs::metadata(&program).unwrap().modified().unwrap(),
            made,
            "an exact copy stays"
        );

        std::fs::write(bundled.join(PROGRAM), "two").unwrap();
        installed(&bundled, &folder).unwrap();
        assert_eq!(std::fs::read(&program).unwrap(), b"two", "an update");
        std::fs::write(folder.join(HELPER).join("Contents/added"), "").unwrap();
        installed(&bundled, &folder).unwrap();
        assert_eq!(contents(&folder.join(HELPER)), contents(&bundled), "something added");
        std::fs::remove_dir_all(folder.join(HELPER)).unwrap();
        std::os::unix::fs::symlink(&bundled, folder.join(HELPER)).unwrap();
        installed(&bundled, &folder).unwrap();
        assert!(
            std::fs::symlink_metadata(folder.join(HELPER)).unwrap().is_dir(),
            "a link is replaced, not followed"
        );
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1, "nothing else is left");
        assert!(installed(&work.join("none"), &folder).is_none());
        std::fs::remove_dir_all(&work).unwrap();
    }
}
