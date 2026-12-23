//! Settings › General › Export your data: what Vix Code keeps on this computer, as Markdown and JSON in a new folder
//! inside one the person picks.
//!
//! The page writes the words (app/src/model/exportAll.ts); Rust picks the place and never says where it is. The page
//! gives short names from a fixed alphabet, so it can't name another place, and nothing that's there is written over.
//! Every text goes through the scanner that keeps secrets out of saved terminals (`terminal_saved::redact`).

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::failure::Failure;
use crate::terminal_saved::redact;
use crate::workspaces::private_folder;

const MAX_FILE: usize = 32 * 1024 * 1024;
const MAX_FILES: usize = 20_000;

/// The export under way: its folder and how many files it has. A new one takes the place of one left half done.
#[derive(Default)]
pub struct Export(Mutex<Option<(PathBuf, usize)>>);

fn storage() -> Failure {
    Failure::new(
        "storage",
        "Vix Code couldn't write there. Choose another folder, or make room, and try again.",
    )
}

/// `Vix Code export 2026-12-22`, or with a number after it: always a folder that wasn't there.
fn new_folder(parent: &Path, day: &str) -> Result<(PathBuf, String), Failure> {
    let digits = |part: &str, length| part.len() == length && part.bytes().all(|b| b.is_ascii_digit());
    let parts: Vec<&str> = day.split('-').collect();
    if !matches!(parts[..], [year, month, date] if digits(year, 4) && digits(month, 2) && digits(date, 2)) {
        return Err(Failure::invalid("That isn't a day."));
    }
    for number in 1..100 {
        let name = if number == 1 {
            format!("Vix Code export {day}")
        } else {
            format!("Vix Code export {day} {number}")
        };
        let folder = parent.join(&name);
        match private_folder(&folder) {
            Ok(()) => return Ok((folder, name)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(storage()),
        }
    }
    Err(storage())
}

/// `requests/0001-add-a-logout-button.md`: at most one folder, small letters, digits and dashes, and a kind it writes.
fn valid_name(name: &str) -> bool {
    let plain =
        |part: &str| (1..=80).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    let Some(stem) = name.strip_suffix(".md").or_else(|| name.strip_suffix(".json")) else {
        return false;
    };
    match stem.split_once('/') {
        Some((folder, file)) => plain(folder) && plain(file),
        None => plain(stem),
    }
}

fn redacted(value: Value) -> Value {
    match value {
        Value::String(text) => Value::String(redact(&text)),
        Value::Array(values) => Value::Array(values.into_iter().map(redacted).collect()),
        Value::Object(fields) => Value::Object(fields.into_iter().map(|(name, value)| (name, redacted(value))).collect()),
        other => other,
    }
}

impl Export {
    fn begin(&self, parent: &Path, day: &str) -> Result<String, Failure> {
        let (folder, name) = new_folder(parent, day)?;
        *self.0.lock().unwrap() = Some((folder, 0));
        Ok(name)
    }

    fn write(&self, name: &str, text: &str) -> Result<(), Failure> {
        if !valid_name(name) || text.len() > MAX_FILE {
            return Err(Failure::invalid("That can't be exported."));
        }
        let safe = if name.ends_with(".json") {
            let value = serde_json::from_str(text).map_err(|_| Failure::invalid("That can't be exported."))?;
            serde_json::to_string_pretty(&redacted(value)).map_err(|_| storage())? + "\n"
        } else {
            redact(text)
        };
        let mut export = self.0.lock().unwrap();
        let (folder, files) = export
            .as_mut()
            .filter(|(_, files)| *files < MAX_FILES)
            .ok_or_else(|| Failure::invalid("There's no export to add to."))?;
        let file = folder.join(name);
        if let Some(parent) = file.parent().filter(|parent| !parent.is_dir()) {
            private_folder(parent).map_err(|_| storage())?;
        }
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options
            .open(&file)
            .and_then(|mut file| file.write_all(safe.as_bytes()))
            .map_err(|_| storage())?;
        *files += 1;
        Ok(())
    }
}

/// Asks where, and makes the new folder there: its name, or null when the person cancelled.
#[tauri::command]
pub async fn export_begin(app: AppHandle, export: State<'_, Export>, day: String) -> Result<Option<String>, Failure> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_title("Export your data");
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_folder(move |folder| {
        let _ = sender.send(folder);
    });
    let Some(folder) = receiver.await.ok().flatten() else {
        return Ok(None);
    };
    let folder = folder
        .into_path()
        .map_err(|_| Failure::new("storage", "That location can't be used."))?;
    export.begin(&folder, &day).map(Some)
}

#[tauri::command]
pub async fn export_write(export: State<'_, Export>, name: String, text: String) -> Result<(), Failure> {
    export.write(&name, &text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place() -> PathBuf {
        let place = std::env::temp_dir().join(format!("vix-export-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&place).unwrap();
        place
    }

    #[test]
    fn each_export_is_a_new_folder_and_writes_over_nothing() {
        let (place, export) = (place(), Export::default());
        assert!(export.write("readme.md", "x").is_err(), "nothing before a folder is chosen");
        assert_eq!(export.begin(&place, "2026-12-22").unwrap(), "Vix Code export 2026-12-22");
        export.write("readme.md", "one\n").unwrap();
        export.write("requests/0001-a.md", "two\n").unwrap();
        assert!(export.write("readme.md", "three\n").is_err());
        assert_eq!(export.begin(&place, "2026-12-22").unwrap(), "Vix Code export 2026-12-22 2");
        let first = place.join("Vix Code export 2026-12-22");
        assert_eq!(std::fs::read_to_string(first.join("readme.md")).unwrap(), "one\n");
        assert_eq!(std::fs::read_to_string(first.join("requests/0001-a.md")).unwrap(), "two\n");
        for bad in ["", "today", "2026-12-22/..", "../2026", "2026-1-1", "20261-2-22"] {
            assert!(export.begin(&place, bad).is_err(), "{bad}");
        }
        std::fs::remove_dir_all(place).unwrap();
    }

    #[test]
    fn a_name_can_only_be_a_plain_file_of_the_export() {
        for good in ["readme.md", "requests.json", "requests/0001-add-a-button.md"] {
            assert!(valid_name(good), "{good}");
        }
        for bad in [
            "", ".md", "a", "a.txt", "A.md", "../a.md", "/a.md", "a/b/c.md", "a/.md", "a//b.md", "a b.md", "a\\b.md", "a.b.md", "é.md",
        ] {
            assert!(!valid_name(bad), "{bad}");
        }
    }

    #[test]
    fn a_secret_never_reaches_a_file_and_json_stays_json() {
        let (place, export) = (place(), Export::default());
        let folder = place.join(export.begin(&place, "2026-12-22").unwrap());
        let key = format!("ghp_{}", "a1B2".repeat(9));
        export.write("a.md", &format!("Use {key} here")).unwrap();
        export
            .write(
                "a.json",
                &serde_json::json!({ "words": [format!("Use \"{key}\"")], "n": 3 }).to_string(),
            )
            .unwrap();
        for name in ["a.md", "a.json"] {
            let text = std::fs::read_to_string(folder.join(name)).unwrap();
            assert!(!text.contains(&key) && text.contains("[redacted]"), "{text}");
        }
        let json: Value = serde_json::from_str(&std::fs::read_to_string(folder.join("a.json")).unwrap()).unwrap();
        assert_eq!(json["n"], 3);
        assert!(export.write("b.json", "{").is_err());
        std::fs::remove_dir_all(place).unwrap();
    }
}
