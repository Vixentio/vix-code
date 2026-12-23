//! The explorer accepts an owner and a relative name. Neither the renderer nor Git supplies a root.
use crate::{
    base_diff::{self, checked_copy, read_bounded, regular},
    commands::AppState,
    failure::Failure,
    terminal::Terminals,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::digest::{digest, SHA256};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::State;
use uuid::Uuid;

const TEXT: usize = 512 * 1024;
const MEDIA: usize = 8 * 1024 * 1024;

fn refused() -> Failure {
    Failure::invalid("This file is missing or cannot be opened safely.")
}

pub(crate) fn valid(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && !path.contains(['\\', ':'])
        && !path.chars().any(|c| {
            c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
        })
        && path.split('/').all(|part| {
            !part.is_empty()
                && !part.starts_with(".vix-original-")
                && !part.starts_with(".vix-revert-")
                && !part.ends_with(['.', ' '])
                && !part.eq_ignore_ascii_case(".git")
                && !part.eq_ignore_ascii_case("git~1")
        })
}

pub(crate) async fn root(state: &AppState, terminals: &Terminals, project: Uuid, lane: Option<Uuid>) -> Result<PathBuf, Failure> {
    let project_root = crate::start_point::project_root(state, project).await?;
    let root = match lane {
        Some(id) if terminals.lane_project(id) == Some(project) => terminals.lane_copy(id).ok_or_else(refused)?,
        Some(_) => return Err(refused()),
        None => project_root,
    };
    checked_copy(&root)?;
    Ok(root)
}

pub(crate) async fn list(root: &Path, ignored: bool) -> Result<Vec<String>, Failure> {
    let mut args = vec!["ls-files", "-t", "-z", "--cached", "--others"];
    if !ignored {
        args.push("--exclude-standard");
    }
    let bytes = base_diff::run(base_diff::git(root), &args, 16 * 1024 * 1024)
        .await
        .map_err(|_| Failure::new("listFailed", "Couldn’t list these files. Try hiding ignored files."))?;
    Ok(crate::lane_folders::present(&bytes)
        .filter_map(|part| std::str::from_utf8(part).ok())
        .filter(|name| valid(name))
        .take(200_001)
        .map(str::to_owned)
        .collect())
}

fn version(bytes: &[u8]) -> String {
    STANDARD.encode(digest(&SHA256, bytes))
}

fn preview(root: &Path, path: &str, reveal: bool) -> Result<Value, Failure> {
    if !valid(path) {
        return Err(refused());
    }
    if !reveal && !base_diff::allowed(path) {
        return Ok(json!({"kind":"hidden"}));
    }
    let size = regular(root, path)?.len();
    if size > MEDIA as u64 {
        return Ok(json!({"kind":"large"}));
    }
    let bytes = read_bounded(root, path, MEDIA)?;
    if bytes.len() > MEDIA {
        return Err(refused());
    }
    if bytes.starts_with(b"%PDF-") {
        #[cfg(target_os = "macos")]
        if let Some(pages) = pages(&bytes) {
            return Ok(json!({"kind":"pdf","pages":pages,"data":STANDARD.encode(bytes)}));
        }
        return Ok(json!({"kind":"unsupported"}));
    }
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(&[255, 216, 255]) {
        Some("jpeg")
    } else if bytes.starts_with(b"GIF89a") || bytes.starts_with(b"GIF87a") {
        Some("gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else {
        None
    };
    if let Some(mime) = mime {
        return Ok(json!({"kind":"image","src":format!("data:image/{mime};base64,{}", STANDARD.encode(bytes))}));
    }
    if bytes.len() > TEXT {
        return Ok(json!({"kind":"large"}));
    }
    if !bytes.contains(&0) {
        if let Ok(text) = std::str::from_utf8(&bytes) {
            return Ok(json!({"kind":"text","version":version(&bytes),"text":text}));
        }
    }
    Ok(json!({"kind":"binary"}))
}

// Rasterize a bounded number of pages locally. The webview never loads an active document.
#[cfg(target_os = "macos")]
fn pages(bytes: &[u8]) -> Option<Vec<String>> {
    use objc2::{
        class, msg_send,
        rc::{autoreleasepool, Retained},
        runtime::AnyObject,
    };
    use objc2_foundation::NSSize;
    #[link(name = "PDFKit", kind = "framework")]
    extern "C" {}
    type Object = Retained<AnyObject>;
    // SAFETY: These selectors use PDFKit's PDFDocument and PDFPage and AppKit's NSImage and
    // NSBitmapImageRep signatures. NSData copies the input and owns the output until encoding ends.
    autoreleasepool(|_| unsafe {
        let data: Object = msg_send![class!(NSData), dataWithBytes: bytes.as_ptr().cast::<std::ffi::c_void>(), length: bytes.len()];
        let allocated: objc2::rc::Allocated<AnyObject> = msg_send![class!(PDFDocument), alloc];
        let document: Option<Object> = msg_send![allocated, initWithData: &*data];
        let document = document?;
        let count: usize = msg_send![&*document, pageCount];
        let mut result = Vec::new();
        for index in 0..count.min(3) {
            let page: Option<Object> = msg_send![&*document, pageAtIndex: index];
            let image: Option<Object> = msg_send![&*page?, thumbnailOfSize: NSSize::new(768., 1024.), forBox: 1isize];
            let tiff: Option<Object> = msg_send![&*image?, TIFFRepresentation];
            let rep: Option<Object> = msg_send![class!(NSBitmapImageRep), imageRepWithData: &*tiff?];
            let properties: Object = msg_send![class!(NSDictionary), dictionary];
            let png: Option<Object> = msg_send![&*rep?, representationUsingType: 4usize, properties: &*properties];
            let png = png?;
            let len: usize = msg_send![&*png, length];
            let ptr: *const std::ffi::c_void = msg_send![&*png, bytes];
            if ptr.is_null() || len > MEDIA {
                return None;
            }
            result.push(format!(
                "data:image/png;base64,{}",
                STANDARD.encode(std::slice::from_raw_parts(ptr.cast::<u8>(), len))
            ));
        }
        (!result.is_empty()).then_some(result)
    })
}

fn save(root: &Path, path: &str, expected: &str, text: &str) -> Result<Value, Failure> {
    if !valid(path) || text.len() > TEXT || text.contains('\0') {
        return Err(refused());
    }
    let read = |root: &Path, path: &str| read_bounded(root, path, TEXT).map(Some);
    let before = read_bounded(root, path, TEXT)?;
    if version(&before) != expected || before.contains(&0) || std::str::from_utf8(&before).is_err() {
        return Err(Failure::new(
            "changedSince",
            "This file changed on disk. Your edit is still here. Copy it before reloading.",
        ));
    }
    base_diff::revert::install(root, path, Some(&before), Some(text.as_bytes().to_vec()), read)?;
    Ok(json!({"kind":"text","text":text,"version":version(text.as_bytes())}))
}

fn read_optional(root: &Path, path: &str) -> Result<Value, Failure> {
    if !valid(path) {
        return Err(refused());
    }
    match root.join(path).symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({"kind":"missing"})),
        _ => preview(root, path, false),
    }
}

fn create(root: &Path, path: &str, text: &str) -> Result<Value, Failure> {
    if !valid(path) || text.len() > TEXT || text.contains('\0') {
        return Err(refused());
    }
    let read = |root: &Path, path: &str| match root.join(path).symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => read_bounded(root, path, TEXT).map(Some),
    };
    if read(root, path)?.is_some() {
        return Err(Failure::new(
            "changedSince",
            "This file already exists on disk. Reload it before editing.",
        ));
    }
    base_diff::revert::install(root, path, None, Some(text.as_bytes().to_vec()), read)?;
    Ok(json!({"kind":"text","text":text,"version":version(text.as_bytes())}))
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Changes,
    List { ignored: bool },
    Read { path: String, reveal: bool },
    ReadOptional { path: String },
    Save { path: String, version: String, text: String },
    Create { path: String, text: String },
}

#[tauri::command]
pub async fn file_panel(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<Terminals>>,
    project: Uuid,
    lane: Option<Uuid>,
    action: Action,
) -> Result<Value, Failure> {
    let _guard = if matches!(action, Action::Save { .. } | Action::Create { .. }) {
        Some(crate::git_panel::WRITER.lock().await)
    } else {
        None
    };
    let root = root(&state, &terminals, project, lane).await?;
    match action {
        Action::Changes => Ok(json!(crate::git_panel::status(&root).await?.changes)),
        Action::List { ignored } => Ok(json!(list(&root, ignored).await?)),
        Action::Read { path, reveal } => tokio::task::spawn_blocking(move || preview(&root, &path, reveal))
            .await
            .map_err(|_| refused())?,
        Action::ReadOptional { path } => tokio::task::spawn_blocking(move || read_optional(&root, &path))
            .await
            .map_err(|_| refused())?,
        Action::Save { path, version, text } => save(&root, &path, &version, &text),
        Action::Create { path, text } => create(&root, &path, &text),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::base_diff::tests::Repo;

    #[test]
    fn reads_and_saves_only_the_version_shown() {
        let repo = Repo::new();
        let shown = preview(&repo.0, "file", false).unwrap();
        let version = shown["version"].as_str().unwrap();
        assert_eq!(shown["text"], "start\n");
        save(&repo.0, "file", version, "edited").unwrap();
        assert!(save(&repo.0, "file", version, "lost").is_err());
        assert_eq!(std::fs::read(repo.0.join("file")).unwrap(), b"edited");
        for name in [
            "../file",
            ".git/config",
            "x/.GiT/config",
            "x//file",
            "/file",
            "x\\file",
            ".git./HEAD",
        ] {
            assert!(!valid(name));
            assert!(preview(&repo.0, name, true).is_err());
        }
    }

    #[test]
    fn secrets_require_a_second_request_and_binary_is_never_text() {
        let repo = Repo::new();
        repo.write("test.key", b"example");
        assert_eq!(preview(&repo.0, "test.key", false).unwrap()["kind"], "hidden");
        assert_eq!(preview(&repo.0, "test.key", true).unwrap()["text"], "example");
        repo.write("binary", &[0, 1]);
        assert_eq!(preview(&repo.0, "binary", true).unwrap()["kind"], "binary");
        repo.write("big", &vec![65; TEXT + 1]);
        assert_eq!(preview(&repo.0, "big", true).unwrap()["kind"], "large");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&repo.0, repo.0.join("link")).unwrap();
            assert!(preview(&repo.0, "link/file", true).is_err());
        }
    }

    #[tokio::test]
    async fn lists_ignored_files_on_request() {
        let repo = Repo::new();
        repo.write(".gitignore", b"output\n");
        repo.write("output", b"ignored");
        assert!(!list(&repo.0, false).await.unwrap().contains(&"output".to_string()));
        assert!(list(&repo.0, true).await.unwrap().contains(&"output".to_string()));
    }

    #[test]
    fn image_signatures_and_hidden_metadata_paths_are_checked() {
        let repo = Repo::new();
        repo.write("sample", b"\x89PNG\r\n\x1a\n");
        assert!(preview(&repo.0, "sample", false).unwrap()["src"]
            .as_str()
            .unwrap()
            .starts_with("data:image/png;base64,"));
        assert!(!valid(".g\u{200c}it/config"));
        assert!(!valid(".vix-original-123"));
    }

    #[test]
    fn read_optional_and_create_handle_missing_instruction_files_without_overwriting() {
        let repo = Repo::new();
        assert_eq!(read_optional(&repo.0, "CLAUDE.md").unwrap()["kind"], "missing");
        let created = create(&repo.0, "CLAUDE.md", "# Project\n").unwrap();
        assert_eq!(created["kind"], "text");
        assert_eq!(created["text"], "# Project\n");
        let version = created["version"].as_str().unwrap().to_string();
        assert_eq!(read_optional(&repo.0, "CLAUDE.md").unwrap()["text"], "# Project\n");
        // Creating again refuses to overwrite an existing file.
        assert_eq!(create(&repo.0, "CLAUDE.md", "wiped").unwrap_err().reason, "changedSince");
        assert_eq!(std::fs::read_to_string(repo.0.join("CLAUDE.md")).unwrap(), "# Project\n");
        // Saving with the current version succeeds; saving again with the stale version is refused.
        save(&repo.0, "CLAUDE.md", &version, "# Updated\n").unwrap();
        assert_eq!(
            save(&repo.0, "CLAUDE.md", &version, "# Stale\n").unwrap_err().reason,
            "changedSince"
        );
        assert_eq!(std::fs::read_to_string(repo.0.join("CLAUDE.md")).unwrap(), "# Updated\n");
        // Unsafe paths are refused.
        assert!(create(&repo.0, "../CLAUDE.md", "x").is_err());
        assert!(create(&repo.0, ".git/CLAUDE.md", "x").is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn pdf_pages_are_returned_as_inert_png_images() {
        let mut pdf = String::from("%PDF-1.4\n");
        let mut table = String::from("xref\n0 4\n0000000000 65535 f \n");
        for (index, object) in [
            "/Type /Catalog /Pages 2 0 R",
            "/Type /Pages /Kids [3 0 R] /Count 1",
            "/Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >>",
        ]
        .iter()
        .enumerate()
        {
            table.push_str(&format!("{:010} 00000 n \n", pdf.len()));
            pdf.push_str(&format!("{} 0 obj\n<< {object} >>\nendobj\n", index + 1));
        }
        pdf.push_str(&format!(
            "{table}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            pdf.len()
        ));
        let imgs = pages(pdf.as_bytes()).unwrap();
        assert_eq!(imgs.len(), 1);
        assert!(imgs[0].starts_with("data:image/png;base64,"));
    }
}
