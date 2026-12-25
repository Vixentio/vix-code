//! Vix Code opened straight from its disk image: a small window that puts it in Applications and opens it from there.
//!
//! Nothing of the app itself runs here: no engine, account, links or other window. The copy is made beside the final
//! place, its signature is checked, and only then does it take the app's name, so Applications never holds half an app.

use std::{
    fs, io,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

use serde::Serialize;
use tauri::{AppHandle, State, WebviewUrl, WebviewWindowBuilder};

const APPLICATIONS: &str = "/Applications";
const BLOCKED: &str = "Vix Code can’t change Applications on this Mac. Drag it there in Finder, which can ask for an administrator.";
const OTHER: &str = "Applications already has a different app with this name. Move it away, then try again.";
const RUNNING: &str = "Vix Code is open. Quit it, then try again.";
const FAILED: &str = "The copy didn’t finish. Nothing in Applications was changed.";

struct Source(PathBuf);

/// The app this process runs from, when that is a disk that can't be written: its disk image, or the read-only copy
/// macOS runs a downloaded app from.
pub(crate) fn source() -> Option<PathBuf> {
    let bundle = bundle_of(&std::env::current_exe().ok()?)?;
    read_only(&bundle).then_some(bundle)
}

fn bundle_of(executable: &Path) -> Option<PathBuf> {
    let bundle = executable.parent()?.parent()?.parent()?;
    (bundle.extension()? == "app" && executable.parent()?.ends_with("Contents/MacOS")).then(|| bundle.to_owned())
}

fn read_only(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    let mut info = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: a NUL-terminated path and room for one statfs, read only after the call says it filled it.
    unsafe { libc::statfs(path.as_ptr(), info.as_mut_ptr()) == 0 && info.assume_init().f_flags & libc::MNT_RDONLY as u32 != 0 }
}

pub(crate) fn run(context: tauri::Context, source: PathBuf) {
    tauri::Builder::default()
        .manage(Source(source))
        .invoke_handler(tauri::generate_handler![install_state, install_move, install_open])
        .setup(|app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("installer.html".into()))
                .title("Install Vix Code")
                .inner_size(620.0, 440.0)
                .resizable(false)
                .maximizable(false)
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .center()
                .build()?;
            Ok(())
        })
        .run(context)
        .expect("Vix Code's installer couldn't start");
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallState {
    /// The system's own picture of the Applications folder, as a data address; none when it can't be read.
    applications: Option<String>,
    version: String,
    /// The version in Applications, when Vix Code is there.
    installed: Option<String>,
    /// That one is this version or a newer one, so there is nothing to install.
    current: bool,
}

#[tauri::command]
fn install_state(app: AppHandle, source: State<Source>) -> InstallState {
    let id = app.config().identifier.clone();
    let version = plist(&source.0, "CFBundleShortVersionString").unwrap_or_default();
    let installed = target(&source.0)
        .filter(|place| plist(place, "CFBundleIdentifier").as_deref() == Some(&id))
        .and_then(|place| plist(&place, "CFBundleShortVersionString"));
    let current = installed.as_deref().is_some_and(|there| parts(there) >= parts(&version));
    InstallState {
        applications: folder_picture(),
        version,
        installed,
        current,
    }
}

/// Copies the app into Applications; the answer to a refusal is a sentence for the window.
#[tauri::command]
async fn install_move(app: AppHandle, source: State<'_, Source>) -> Result<(), String> {
    let (source, id) = (source.0.clone(), app.config().identifier.clone());
    tauri::async_runtime::spawn_blocking(move || {
        if running(&id) {
            return Err(RUNNING);
        }
        install(&source, Path::new(APPLICATIONS), &id)
    })
    .await
    .unwrap_or(Err(FAILED))
    .map_err(str::to_owned)
}

/// Opens the installed app and ends this one. `-n`: macOS would otherwise bring this copy forward, having the same id.
#[tauri::command]
fn install_open(app: AppHandle, source: State<Source>) -> Result<(), String> {
    let place = target(&source.0).ok_or(FAILED)?;
    match Command::new("/usr/bin/open").arg("-n").arg(&place).status() {
        Ok(status) if status.success() => {
            app.exit(0);
            Ok(())
        }
        _ => Err("Vix Code is in Applications, but macOS didn’t open it. Open it from there.".into()),
    }
}

fn target(source: &Path) -> Option<PathBuf> {
    Some(Path::new(APPLICATIONS).join(source.file_name()?))
}

fn install(source: &Path, folder: &Path, id: &str) -> Result<(), &'static str> {
    let place = folder.join(source.file_name().ok_or(FAILED)?);
    let existing = match fs::symlink_metadata(&place) {
        Ok(found) if found.is_dir() && plist(&place, "CFBundleIdentifier").as_deref() == Some(id) => true,
        Ok(_) => return Err(OTHER),
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(_) => return Err(BLOCKED),
    };
    let copy = folder.join(format!(".vix-code-install-{}", std::process::id()));
    // Made here first, so what is copied into and removed again is always this install's own folder.
    fs::create_dir(&copy).map_err(|_| BLOCKED)?;
    let done = place_copy(source, &copy, &place, existing);
    let _ = fs::remove_dir_all(&copy);
    done
}

fn place_copy(source: &Path, copy: &Path, place: &Path, existing: bool) -> Result<(), &'static str> {
    // Without the mark of a download: macOS checked this app when it opened it, and its signature is checked again here.
    if !quiet(Command::new("/usr/bin/ditto").arg("--noqtn").arg(source).arg(copy)) {
        return Err(FAILED);
    }
    if !quiet(Command::new("/usr/bin/codesign").args(["--verify", "--deep", "--strict"]).arg(copy)) {
        return Err("The copy doesn’t match its signature. Download Vix Code again.");
    }
    if existing { swap(copy, place) } else { fs::rename(copy, place) }.map_err(|_| BLOCKED)
}

/// Both names change hands in one step; the old app is then where the copy was, and goes with it.
fn swap(copy: &Path, place: &Path) -> io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let (from, to) = (
        std::ffi::CString::new(copy.as_os_str().as_bytes())?,
        std::ffi::CString::new(place.as_os_str().as_bytes())?,
    );
    // SAFETY: two NUL-terminated paths that outlive the call.
    match unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_SWAP) } {
        0 => Ok(()),
        _ => Err(io::Error::last_os_error()),
    }
}

fn quiet(command: &mut Command) -> bool {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

fn plist(bundle: &Path, key: &str) -> Option<String> {
    let read = Command::new("/usr/bin/plutil")
        .args(["-extract", key, "raw", "-o", "-"])
        .arg(bundle.join("Contents/Info.plist"))
        .output()
        .ok()?;
    read.status
        .success()
        .then(|| String::from_utf8_lossy(&read.stdout).trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn parts(version: &str) -> Vec<u64> {
    version.split('.').map(|part| part.parse().unwrap_or(0)).collect()
}

fn running(id: &str) -> bool {
    let apps = objc2_app_kit::NSRunningApplication::runningApplicationsWithBundleIdentifier(&objc2_foundation::NSString::from_str(id));
    let own = std::process::id() as i32;
    apps.iter().any(|app| app.processIdentifier() != own)
}

fn folder_picture() -> Option<String> {
    use base64::Engine;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSWorkspace};
    let icon = NSWorkspace::sharedWorkspace().iconForFile(&objc2_foundation::NSString::from_str(APPLICATIONS));
    let sizes = NSBitmapImageRep::imageRepsWithData(&*icon.TIFFRepresentation()?);
    let best = sizes
        .iter()
        .filter(|size| size.pixelsWide() >= 256)
        .min_by_key(|size| size.pixelsWide())?;
    let best = best.downcast::<NSBitmapImageRep>().ok()?;
    // SAFETY: no properties are passed, so none can have the wrong type.
    let png = unsafe { best.representationUsingType_properties(NSBitmapImageFileType::PNG, &objc2_foundation::NSDictionary::new()) }?;
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png.to_vec())
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "test.vix.install";

    /// A tiny signed app: a copy of a system program with an Info.plist, signed for this computer only.
    fn app(folder: &Path, id: &str, version: &str) -> PathBuf {
        let bundle = folder.join("Tiny.app");
        fs::create_dir_all(bundle.join("Contents/MacOS")).unwrap();
        fs::copy("/usr/bin/true", bundle.join("Contents/MacOS/tiny")).unwrap();
        fs::write(
            bundle.join("Contents/Info.plist"),
            format!(
                r#"<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>{id}</string><key>CFBundleExecutable</key><string>tiny</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>{version}</string></dict></plist>"#
            ),
        )
        .unwrap();
        assert!(quiet(
            Command::new("/usr/bin/codesign").args(["--force", "--sign", "-"]).arg(&bundle)
        ));
        bundle
    }

    struct Folders(PathBuf);
    impl Folders {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("vix-install-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(root.join("image")).unwrap();
            fs::create_dir_all(root.join("Applications")).unwrap();
            Self(root)
        }
        fn image(&self) -> PathBuf {
            self.0.join("image")
        }
        fn applications(&self) -> PathBuf {
            self.0.join("Applications")
        }
        fn there(&self) -> Vec<String> {
            fs::read_dir(self.applications())
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect()
        }
    }
    impl Drop for Folders {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn it_installs_and_then_replaces_an_older_one_leaving_nothing_else_behind() {
        let folders = Folders::new();
        install(&app(&folders.image(), ID, "0.1.8"), &folders.applications(), ID).unwrap();
        assert_eq!(folders.there(), ["Tiny.app"]);
        install(&app(&folders.image(), ID, "0.1.9"), &folders.applications(), ID).unwrap();
        assert_eq!(folders.there(), ["Tiny.app"]);
        assert_eq!(
            plist(&folders.applications().join("Tiny.app"), "CFBundleShortVersionString").as_deref(),
            Some("0.1.9")
        );
    }

    #[test]
    fn another_app_or_a_link_with_its_name_is_left_alone() {
        let folders = Folders::new();
        let source = app(&folders.image(), ID, "0.1.9");
        let other = app(&folders.applications(), "test.someone.else", "3.0");
        assert_eq!(install(&source, &folders.applications(), ID), Err(OTHER));
        assert_eq!(plist(&other, "CFBundleIdentifier").as_deref(), Some("test.someone.else"));
        fs::remove_dir_all(&other).unwrap();
        std::os::unix::fs::symlink(&source, &other).unwrap();
        assert_eq!(install(&source, &folders.applications(), ID), Err(OTHER));
        assert!(fs::symlink_metadata(&other).unwrap().is_symlink());
    }

    #[test]
    fn a_changed_app_and_a_folder_it_cannot_write_change_nothing() {
        use std::os::unix::fs::PermissionsExt;
        let folders = Folders::new();
        let source = app(&folders.image(), ID, "0.1.9");
        fs::set_permissions(folders.applications(), fs::Permissions::from_mode(0o555)).unwrap();
        assert_eq!(install(&source, &folders.applications(), ID), Err(BLOCKED));
        fs::set_permissions(folders.applications(), fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(source.join("Contents/Info.plist"), "changed").unwrap();
        assert!(install(&source, &folders.applications(), ID).unwrap_err().contains("signature"));
        assert!(folders.there().is_empty());
    }

    #[test]
    fn only_an_app_on_a_read_only_disk_offers_to_install_itself() {
        assert_eq!(
            bundle_of(Path::new("/Volumes/Vix Code/Vix Code.app/Contents/MacOS/vix-code")),
            Some("/Volumes/Vix Code/Vix Code.app".into())
        );
        assert_eq!(bundle_of(Path::new("/build/target/debug/vix-code")), None);
        assert!(read_only(Path::new("/usr/bin")), "the system's own disk is read-only");
        assert!(!read_only(&std::env::temp_dir()));
        assert!(!read_only(Path::new(APPLICATIONS)));
        assert_eq!(source(), None);
    }

    #[test]
    fn versions_are_compared_by_number() {
        assert!(parts("0.1.10") > parts("0.1.9"));
        assert!(parts("0.1.9") >= parts("0.1.9"));
    }
}
