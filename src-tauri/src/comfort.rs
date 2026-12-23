//! Per-computer comfort settings (`comfort.json`: theme, zoom, code size, sounds, shortcuts, presets) and macOS
//! system alert sounds. Stored under the app's own settings folder with atomic replacement; a damaged file yields
//! `None` so the UI falls back to defaults. Sounds are chosen strictly from macOS's built-in allowlist.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, State};

use crate::failure::Failure;

const MAX_BYTES: usize = 256 * 1024;
const VERSION: u64 = 1;

/// Built-in macOS alert sounds in `/System/Library/Sounds/*.aiff`.
pub const SYSTEM_SOUNDS: &[&str] = &[
    "Basso",
    "Blow",
    "Bottle",
    "Frog",
    "Funk",
    "Glass",
    "Hero",
    "Morse",
    "Ping",
    "Pop",
    "Purr",
    "Sosumi",
    "Submarine",
    "Tink",
];

pub struct ComfortFile {
    path: PathBuf,
    lock: Mutex<()>,
}

impl ComfortFile {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            lock: Mutex::new(()),
        }
    }

    /// Reads `comfort.json`. Missing, oversized or damaged files return `None` so defaults apply.
    pub fn load(&self) -> Option<String> {
        let _guard = self.lock.lock().ok()?;
        read_checked(&self.path)
    }

    /// Validates and atomically writes `comfort.json`.
    pub fn save(&self, raw: &str) -> Result<(), Failure> {
        validate_json(raw)?;
        let _guard = self
            .lock
            .lock()
            .map_err(|_| Failure::new("internal", "Settings couldn't be saved."))?;
        write_atomic(&self.path, raw.as_bytes())
    }
}

fn read_checked(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES as u64 {
        return None;
    }
    let text = fs::read_to_string(path).ok()?;
    validate_json(&text).ok()?;
    Some(text)
}

fn validate_json(raw: &str) -> Result<(), Failure> {
    if raw.len() > MAX_BYTES {
        return Err(Failure::invalid("Settings file is too large."));
    }
    let parsed: serde_json::Value = serde_json::from_str(raw).map_err(|_| Failure::invalid("Settings must be valid JSON."))?;
    let version = parsed.as_object().and_then(|obj| obj.get("version")).and_then(|v| v.as_u64());
    if version != Some(VERSION) {
        return Err(Failure::invalid("Unsupported settings version."));
    }
    Ok(())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), Failure> {
    let parent = path
        .parent()
        .ok_or_else(|| Failure::new("internal", "Settings folder isn't available."))?;
    fs::create_dir_all(parent).map_err(|_| Failure::new("internal", "Settings folder couldn't be created."))?;
    let temp = parent.join(format!(".comfort-{}.tmp", uuid::Uuid::new_v4()));
    let write_result = (|| -> std::io::Result<()> {
        let mut opts = fs::OpenOptions::new();
        opts.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temp);
        return Err(Failure::new("internal", "Settings couldn't be saved."));
    }
    if fs::rename(&temp, path).is_err() {
        let _ = fs::remove_file(&temp);
        return Err(Failure::new("internal", "Settings couldn't be saved."));
    }
    Ok(())
}

pub fn allowlisted_sound(name: &str) -> Option<&'static str> {
    SYSTEM_SOUNDS.iter().copied().find(|&sound| sound == name)
}

/// Text stays as it was typed: a request holds file names, flags and code, which macOS would "correct" ("changelog" to
/// "changeling", `--flag` to a dash, straight quotes to curly ones). WebKit reads these once, for its first web view, so
/// this comes before any window. Only registered, never written: what the person turns on
/// themselves (WebKit keeps that) still wins.
#[cfg(target_os = "macos")]
pub fn leave_typed_text_alone() {
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;

    // SAFETY: NSUserDefaults, NSMutableDictionary and NSNumber are Foundation classes; each message has the signature
    // Foundation declares, and registerDefaults: copies the dictionary.
    autoreleasepool(|_| unsafe {
        let off: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithBool: false];
        let values: Retained<AnyObject> = msg_send![class!(NSMutableDictionary), dictionary];
        for key in [
            "WebAutomaticSpellingCorrectionEnabled",
            "WebAutomaticQuoteSubstitutionEnabled",
            "WebAutomaticDashSubstitutionEnabled",
        ] {
            let key = NSString::from_str(key);
            let _: () = msg_send![&*values, setObject: &*off, forKey: &*key];
        }
        let defaults: Retained<AnyObject> = msg_send![class!(NSUserDefaults), standardUserDefaults];
        let _: () = msg_send![&*defaults, registerDefaults: &*values];
    });
}

#[cfg(target_os = "macos")]
fn play_macos_sound(name: &'static str) {
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;

    // SAFETY: NSSound is an AppKit class called on the main thread; soundNamed: returns an optional Retained object
    // and play starts asynchronous playback of the system alert sound without extra permissions.
    autoreleasepool(|_| unsafe {
        let ns_name = NSString::from_str(name);
        let sound: Option<Retained<AnyObject>> = msg_send![class!(NSSound), soundNamed: &*ns_name];
        if let Some(sound) = sound {
            let _: bool = msg_send![&*sound, play];
        }
    });
}

/// The families of this Mac's fixed-width fonts, as AppKit has them. The page checks each name (model/comfort.ts).
#[cfg(target_os = "macos")]
fn fixed_width_families() -> std::collections::BTreeSet<String> {
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_foundation::{NSArray, NSString};

    const FIXED_PITCH: usize = 1 << 10; // NSFixedPitchFontMask
                                        // SAFETY: NSFontManager and NSFont are AppKit classes used on the main thread (a command that isn't async); each
                                        // message has the signature AppKit declares, and a font or a family that isn't there is nil.
    autoreleasepool(|_| unsafe {
        let manager: Retained<AnyObject> = msg_send![class!(NSFontManager), sharedFontManager];
        let names: Option<Retained<NSArray<NSString>>> = msg_send![&*manager, availableFontNamesWithTraits: FIXED_PITCH];
        let mut families = std::collections::BTreeSet::new();
        for name in names.iter().flat_map(|names| names.iter()) {
            let font: Option<Retained<AnyObject>> = msg_send![class!(NSFont), fontWithName: &*name, size: 12.0f64];
            let Some(font) = font else { continue };
            let family: Option<Retained<NSString>> = msg_send![&*font, familyName];
            // macOS's own hidden families start with a dot.
            if let Some(family) = family.map(|family| family.to_string()).filter(|family| !family.starts_with('.')) {
                families.insert(family);
            }
        }
        families
    })
}

#[tauri::command]
pub fn code_fonts() -> Vec<String> {
    #[cfg(target_os = "macos")]
    return fixed_width_families().into_iter().take(500).collect();
    #[cfg(not(target_os = "macos"))]
    Vec::new()
}

#[tauri::command]
pub fn comfort_load(store: State<'_, ComfortFile>) -> Result<Option<String>, Failure> {
    Ok(store.load())
}

#[tauri::command]
pub fn comfort_save(store: State<'_, ComfortFile>, raw: String) -> Result<(), Failure> {
    store.save(&raw)
}

#[tauri::command]
pub fn comfort_play_sound(app: AppHandle, name: String) -> Result<(), Failure> {
    let sound = allowlisted_sound(&name).ok_or_else(|| Failure::invalid("Unknown system sound."))?;
    #[cfg(target_os = "macos")]
    {
        let _ = app.run_on_main_thread(move || play_macos_sound(sound));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, sound);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn typed_text_is_left_alone() {
        use objc2::rc::Retained;
        use objc2::runtime::AnyObject;
        use objc2::{class, msg_send};
        use objc2_foundation::NSString;

        leave_typed_text_alone();
        // SAFETY: as in `leave_typed_text_alone`; objectForKey: is nil for a key nobody set or registered.
        unsafe {
            let defaults: Retained<AnyObject> = msg_send![class!(NSUserDefaults), standardUserDefaults];
            for what in ["SpellingCorrection", "QuoteSubstitution", "DashSubstitution"] {
                let key = NSString::from_str(&format!("WebAutomatic{what}Enabled"));
                let value: Option<Retained<AnyObject>> = msg_send![&*defaults, objectForKey: &*key];
                let on: bool = msg_send![&*defaults, boolForKey: &*key];
                assert!(value.is_some() && !on, "{what}");
            }
        }
    }

    fn temp_store() -> (ComfortFile, PathBuf) {
        let dir = std::env::temp_dir().join(format!("vix-comfort-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("comfort.json");
        (ComfortFile::new(path), dir)
    }

    #[test]
    fn saves_and_loads_versioned_comfort_settings() {
        let (store, dir) = temp_store();
        assert_eq!(store.load(), None);
        let json = r#"{"version":1,"theme":"graphite","zoom":120}"#;
        store.save(json).unwrap();
        assert_eq!(store.load().as_deref(), Some(json));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn damaged_or_wrong_version_files_fall_back_to_none() {
        let (store, dir) = temp_store();
        for bad in ["", "{not json", "[]", r#"{"version":2}"#, r#"{"theme":"dark"}"#] {
            fs::write(&store.path, bad).unwrap();
            assert_eq!(store.load(), None, "{bad}");
        }
        assert!(store.save("{bad").is_err());
        assert!(store.save(r#"{"version":99}"#).is_err());
        let huge = format!(r#"{{"version":1,"pad":"{}"}}"#, "a".repeat(MAX_BYTES));
        assert!(store.save(&huge).is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_macs_fixed_width_fonts_are_listed_by_family() {
        let fonts = code_fonts();
        assert!(fonts.iter().any(|font| font == "Menlo"), "{fonts:?}");
        assert!(!fonts.iter().any(|font| font == "Helvetica" || font.starts_with('.')), "{fonts:?}");
    }

    #[test]
    fn only_allowlisted_macos_sounds_are_accepted() {
        for name in ["Glass", "Pop", "Ping", "Hero", "Tink"] {
            assert_eq!(allowlisted_sound(name), Some(name));
        }
        for bad in [
            "",
            "glass",
            "../Glass",
            "Glass.aiff",
            "Submarine;rm",
            "/System/Library/Sounds/Glass.aiff",
        ] {
            assert_eq!(allowlisted_sound(bad), None, "{bad}");
        }
    }
}
