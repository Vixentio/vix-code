//! A message's attachments: screenshots pasted into the composer, files dropped on it or picked with the native file
//! dialog. The webview never names a path. It hands Rust the bytes of a pasted or dropped file (it has no path for
//! them), or asks Rust to open the file dialog; Rust checks each file's type and size, writes a copy into a folder it
//! manages and answers a reference: the copy's name (Rust's own, `<stem>-<8 hex>.<ext>`), a display name, the size and
//! whether it is an image. Copies wait in a draft's folder until a message is sent; `thread_start` and `thread_steer`
//! then copy the referenced files into the thread's folder and give the engine those paths, which it checks again
//! (`attachmentsV1`, the engine's `LaneAttachments`).
//!
//! The folders are in the engine's data folder, `Attachments/drafts/<draft>/` and `Attachments/<thread>/`, owner-only.
//! A thread's folder goes with its lane (`thread_archive`); drafts nobody sent are swept at launch after 30 days.
//!
//! Attached text and code files are read for passwords and keys by the engine's `SecretScanner` (`attachmentSecretsV1`,
//! the owner's decision of 2026-12-19): `attachment_check` asks before a message goes, and `thread_start` and
//! `thread_steer` are refused while a file holds a finding the person didn't send anyway (`AttachmentRef::approved`).
//! An engine that can't read them gets no text files at all (`commands::placed`). A finding names the file, the kind
//! and the line, never what was found.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

use crate::failure::Failure;

/// Attachments on one message.
pub const MAX_COUNT: usize = 10;
/// One attachment.
pub const MAX_BYTES: u64 = 20 * 1024 * 1024;
/// One message's attachments together.
pub const MAX_TOTAL: u64 = 50 * 1024 * 1024;
/// A draft nobody sent is swept after this long.
const DRAFT_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const STEM_CHARS: usize = 40;
const NAME_CHARS: usize = 120;

pub const IMAGE_TYPES: &[&str] = &["png", "jpg", "jpeg", "gif", "webp"];
/// What agents read as text (and PDFs, which Claude Code reads). Never a program: nothing here is run.
pub const DOCUMENT_TYPES: &[&str] = &[
    "pdf", "txt", "md", "markdown", "json", "csv", "tsv", "log", "yaml", "yml", "toml", "xml", "html", "css", "scss", "svg", "js", "jsx",
    "mjs", "cjs", "ts", "tsx", "py", "rb", "go", "rs", "swift", "kt", "java", "c", "h", "cpp", "hpp", "cs", "php", "sh", "sql", "diff",
    "patch",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Image,
    File,
}

/// What the webview knows of an attachment: Rust's name for the copy, the person's name for it, its size and kind.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub kind: Kind,
}

/// An attachment a message sends: the draft it waits in and Rust's name for it, and whether the person chose Send
/// anyway after the scanner found something in it.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AttachmentRef {
    pub draft: Uuid,
    pub id: String,
    #[serde(default)]
    pub approved: bool,
}

/// One finding of the engine's scanner in an attachment: Rust's name for the file, the scanner's word for the kind
/// (`aws_access_key`), `high` or `medium`, and the line. Never a character of what was found.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Secret {
    pub file: String,
    pub kind: String,
    pub confidence: String,
    pub line: u64,
}

/// At most this many findings cross to the window.
const MAX_SECRETS: usize = 50;

/// The engine's findings, checked: a well-formed file name, a kind word of lowercase letters and `_`, a known
/// confidence and a line number; anything else is dropped, and at most 50 pass.
pub fn secrets_from(value: Option<&serde_json::Value>) -> Vec<Secret> {
    let Some(items) = value.and_then(serde_json::Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let file = item.get("file")?.as_str()?;
            let kind = item.get("kind")?.as_str()?;
            let confidence = item.get("confidence")?.as_str()?;
            let line = item.get("line")?.as_u64()?;
            let kind_ok = !kind.is_empty() && kind.len() <= 40 && kind.chars().all(|c| c.is_ascii_lowercase() || c == '_');
            let ok = valid_id(file).is_ok() && kind_ok && matches!(confidence, "high" | "medium") && (1..=100_000_000).contains(&line);
            ok.then(|| Secret {
                file: file.to_string(),
                kind: kind.to_string(),
                confidence: confidence.to_string(),
                line,
            })
        })
        .take(MAX_SECRETS)
        .collect()
}

/// A file the engine's scanner reads: text and code, never images or PDFs (the engine's `LaneAttachments.scanned`).
pub fn is_scanned(id: &str) -> bool {
    id.rsplit_once('.')
        .is_some_and(|(_, ext)| ext != "pdf" && DOCUMENT_TYPES.contains(&ext))
}

#[derive(Debug, Serialize)]
pub struct Refused {
    pub name: String,
    pub message: String,
}

/// The file dialog's answer: the files kept, and the ones refused with why.
#[derive(Debug, Serialize)]
pub struct Picked {
    pub added: Vec<Attachment>,
    pub refused: Vec<Refused>,
}

fn refused(reason: &str, message: &str) -> Failure {
    Failure::new(reason, message)
}

fn type_refused() -> Failure {
    refused(
        "attachmentType",
        "Vix Code attaches images (PNG, JPEG, GIF, WebP), PDFs and text files.",
    )
}

fn too_large() -> Failure {
    refused("attachmentTooLarge", "Each attachment can be up to 20 MB.")
}

fn storage() -> Failure {
    refused("attachmentStorage", "Vix Code couldn't keep that attachment.")
}

fn missing() -> Failure {
    refused(
        "attachmentMissing",
        "An attachment is no longer there. Remove it and attach it again.",
    )
}

/// The extension Rust keeps (lowercase, `jpeg` as given), or a refusal.
fn extension(name: &str) -> Result<String, Failure> {
    let ext = name
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .ok_or_else(type_refused)?;
    if IMAGE_TYPES.contains(&ext.as_str()) || DOCUMENT_TYPES.contains(&ext.as_str()) {
        Ok(ext)
    } else {
        Err(type_refused())
    }
}

pub fn kind_of(ext: &str) -> Kind {
    if IMAGE_TYPES.contains(&ext) {
        Kind::Image
    } else {
        Kind::File
    }
}

/// The person's name for a file, as shown: the last path component, no control characters, bounded.
pub fn display_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = last
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '\u{2028}' | '\u{2029}'))
        .take(NAME_CHARS)
        .collect();
    let clean = clean.trim();
    if clean.is_empty() {
        "Attachment".into()
    } else {
        clean.into()
    }
}

/// Rust's stem for a copy: lowercase ASCII letters and digits, `-` and `_`, starting with a letter or digit.
fn stem(name: &str) -> String {
    let base = name.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(name);
    let mut out = String::new();
    for c in base.chars().flat_map(char::to_lowercase) {
        let c = if c.is_ascii_alphanumeric() || c == '_' { c } else { '-' };
        if c == '-' && (out.is_empty() || out.ends_with('-')) {
            continue;
        }
        out.push(c);
        if out.len() >= STEM_CHARS {
            break;
        }
    }
    let out = out.trim_matches(['-', '_']).to_string();
    if out.is_empty() {
        "attachment".into()
    } else {
        out
    }
}

/// Rust's name for a copy, checked: the form `make_id` writes and nothing else (no separator, no step up, one dot).
pub fn valid_id(id: &str) -> Result<(), Failure> {
    let invalid = || Failure::invalid("That isn't an attachment of this message.");
    let (stem, ext) = id.split_once('.').ok_or_else(invalid)?;
    let ok_stem = !stem.is_empty()
        && stem.len() <= STEM_CHARS + 9
        && stem
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
        && !stem.starts_with(['-', '_']);
    let ok_ext = IMAGE_TYPES.contains(&ext) || DOCUMENT_TYPES.contains(&ext);
    if ok_stem && ok_ext {
        Ok(())
    } else {
        Err(invalid())
    }
}

fn make_id(name: &str, ext: &str) -> String {
    let random = Uuid::new_v4().simple().to_string();
    format!("{}-{}.{}", stem(name), &random[..8], ext)
}

/// The bytes are what the name says: an image's signature, a PDF's, or text (no NUL in the first 8 KB).
pub(crate) fn content_matches(ext: &str, bytes: &[u8]) -> bool {
    match ext {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "webp" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "pdf" => bytes.starts_with(b"%PDF-"),
        _ => !bytes[..bytes.len().min(8192)].contains(&0),
    }
}

/// A folder of Rust's, owner-only, refused when something put a link in its place.
fn own_folder(path: &Path) -> Result<(), Failure> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(|_| storage())?;
    let metadata = fs::symlink_metadata(path).map_err(|_| storage())?;
    if !metadata.is_dir() {
        return Err(storage());
    }
    Ok(())
}

/// The size of a regular file (never a link), or None.
fn regular_size(path: &Path) -> Option<u64> {
    fs::symlink_metadata(path).ok().filter(|m| m.is_file()).map(|m| m.len())
}

fn write_new(path: &Path, bytes: &[u8]) -> Result<(), Failure> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|_| storage())?;
    file.write_all(bytes).map_err(|_| storage())
}

pub struct Store {
    root: PathBuf,
}

impl Store {
    /// `root` is `<engine data>/Attachments`, the folder the engine checks.
    pub fn new(root: PathBuf) -> Self {
        Store { root }
    }

    fn draft_folder(&self, draft: Uuid) -> PathBuf {
        self.root.join("drafts").join(draft.to_string())
    }

    pub fn thread_folder(&self, thread: Uuid) -> PathBuf {
        self.root.join(thread.to_string())
    }

    fn files(folder: &Path) -> Vec<(String, u64)> {
        let Ok(entries) = fs::read_dir(folder) else { return Vec::new() };
        entries
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                Some((name, regular_size(&entry.path())?))
            })
            .collect()
    }

    /// Keeps `bytes`, named `name` by the person, in the draft's folder.
    pub fn add(&self, draft: Uuid, name: &str, bytes: &[u8]) -> Result<Attachment, Failure> {
        let ext = extension(name)?;
        if bytes.is_empty() {
            return Err(refused("attachmentEmpty", "That file is empty."));
        }
        if bytes.len() as u64 > MAX_BYTES {
            return Err(too_large());
        }
        if !content_matches(&ext, bytes) {
            return Err(refused("attachmentContent", "That file isn't the kind its name says."));
        }
        let folder = self.draft_folder(draft);
        own_folder(&folder)?;
        let kept = Self::files(&folder);
        if kept.len() >= MAX_COUNT {
            return Err(refused("attachmentTooMany", "A message takes up to 10 attachments."));
        }
        if kept.iter().map(|(_, size)| size).sum::<u64>() + bytes.len() as u64 > MAX_TOTAL {
            return Err(refused("attachmentTotal", "A message's attachments can be up to 50 MB together."));
        }
        let id = make_id(name, &ext);
        write_new(&folder.join(&id), bytes)?;
        Ok(Attachment {
            id,
            name: display_name(name),
            size: bytes.len() as u64,
            kind: kind_of(&ext),
        })
    }

    /// Keeps a copy of a file the person picked in the file dialog.
    pub fn add_file(&self, draft: Uuid, path: &Path) -> Result<Attachment, Failure> {
        let name = path.file_name().and_then(|n| n.to_str()).map(str::to_owned).unwrap_or_default();
        extension(&name)?;
        let metadata = fs::metadata(path).map_err(|_| missing())?;
        if !metadata.is_file() {
            return Err(type_refused());
        }
        if metadata.len() > MAX_BYTES {
            return Err(too_large());
        }
        let bytes = fs::read(path).map_err(|_| missing())?;
        self.add(draft, &name, &bytes)
    }

    pub fn remove(&self, draft: Uuid, id: &str) -> Result<(), Failure> {
        valid_id(id)?;
        let path = self.draft_folder(draft).join(id);
        if regular_size(&path).is_some() {
            fs::remove_file(path).map_err(|_| storage())?;
        }
        Ok(())
    }

    /// An image's bytes for its thumbnail: from the thread's folder, else the draft's. Never a document's.
    pub fn preview(&self, owner: Uuid, id: &str) -> Result<Vec<u8>, Failure> {
        valid_id(id)?;
        let ext = extension(id)?;
        if kind_of(&ext) != Kind::Image {
            return Err(Failure::invalid("Only images have a preview."));
        }
        for folder in [self.thread_folder(owner), self.draft_folder(owner)] {
            let path = folder.join(id);
            if regular_size(&path).is_some_and(|size| size <= MAX_BYTES) {
                return fs::read(path).map_err(|_| missing());
            }
        }
        Err(missing())
    }

    /// The draft copies of a message's attachments, for the engine to read before the message goes.
    pub fn draft_paths(&self, refs: &[AttachmentRef]) -> Result<Vec<String>, Failure> {
        if refs.len() > MAX_COUNT {
            return Err(refused("attachmentTooMany", "A message takes up to 10 attachments."));
        }
        refs.iter()
            .map(|item| {
                valid_id(&item.id)?;
                let path = self.draft_folder(item.draft).join(&item.id);
                regular_size(&path).ok_or_else(missing)?;
                Ok(path.to_string_lossy().into_owned())
            })
            .collect()
    }

    /// Copies a message's attachments into the thread's folder; answers the copies' absolute paths, in order.
    pub fn place(&self, refs: &[AttachmentRef], thread: Uuid) -> Result<Vec<String>, Failure> {
        if refs.len() > MAX_COUNT {
            return Err(refused("attachmentTooMany", "A message takes up to 10 attachments."));
        }
        let mut sources = Vec::with_capacity(refs.len());
        let mut total = 0;
        for (index, item) in refs.iter().enumerate() {
            valid_id(&item.id)?;
            if refs[..index].iter().any(|other| other.id == item.id) {
                return Err(Failure::invalid("An attachment is listed twice."));
            }
            let source = self.draft_folder(item.draft).join(&item.id);
            let size = regular_size(&source).ok_or_else(missing)?;
            if size > MAX_BYTES {
                return Err(too_large());
            }
            total += size;
            sources.push(source);
        }
        if total > MAX_TOTAL {
            return Err(refused("attachmentTotal", "A message's attachments can be up to 50 MB together."));
        }
        let folder = self.thread_folder(thread);
        own_folder(&folder)?;
        let mut placed = Vec::with_capacity(sources.len());
        for (source, item) in sources.iter().zip(refs) {
            let target = folder.join(&item.id);
            if regular_size(&target).is_none() {
                fs::copy(source, &target).map_err(|_| storage())?;
            }
            placed.push(target.to_string_lossy().into_owned());
        }
        Ok(placed)
    }

    /// The drafts a sent message used, gone (their copies are in the thread's folder now).
    pub fn discard(&self, refs: &[AttachmentRef]) {
        let mut drafts: Vec<Uuid> = refs.iter().map(|item| item.draft).collect();
        drafts.dedup();
        for draft in drafts {
            let _ = fs::remove_dir_all(self.draft_folder(draft));
        }
    }

    /// A lane's attachments, gone with it.
    pub fn forget_thread(&self, thread: Uuid) {
        let _ = fs::remove_dir_all(self.thread_folder(thread));
    }

    /// Drafts last changed more than 30 days before `now`, gone.
    pub fn sweep(&self, now: SystemTime) {
        let Ok(entries) = fs::read_dir(self.root.join("drafts")) else {
            return;
        };
        for entry in entries.flatten() {
            let old = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|modified| now.duration_since(modified).ok())
                .is_some_and(|age| age > DRAFT_AGE);
            let is_draft = entry.file_name().to_str().is_some_and(|name| Uuid::parse_str(name).is_ok());
            if old && is_draft {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }
}

/// Percent-decoding of a header value the webview encoded with `encodeURIComponent`.
pub(crate) fn percent_decoded(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn header<'a>(request: &'a Request<'_>, name: &str) -> Option<&'a str> {
    request.headers().get(name).and_then(|value| value.to_str().ok())
}

/// Keeps a pasted or dropped file. The body is its bytes; `x-vix-draft` names the draft and `x-vix-name` (percent
/// encoded) the person's name for it.
#[tauri::command]
pub async fn attachment_add(store: State<'_, Arc<Store>>, request: Request<'_>) -> Result<Attachment, Failure> {
    let invalid = || Failure::invalid("That attachment can't be kept.");
    let draft = header(&request, "x-vix-draft")
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(invalid)?;
    let name = header(&request, "x-vix-name").and_then(percent_decoded).ok_or_else(invalid)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(invalid());
    };
    if bytes.len() as u64 > MAX_BYTES {
        return Err(too_large());
    }
    let bytes = bytes.clone();
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.add(draft, &name, &bytes))
        .await
        .map_err(|_| storage())?
}

/// Opens the system's file dialog; keeps a copy of each file picked. None when the person cancels.
#[tauri::command]
pub async fn attachment_pick(app: AppHandle, store: State<'_, Arc<Store>>, draft: Uuid) -> Result<Option<Picked>, Failure> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let mut types: Vec<&str> = IMAGE_TYPES.to_vec();
    types.extend_from_slice(DOCUMENT_TYPES);
    app.dialog()
        .file()
        .set_title("Attach files")
        .add_filter("Images, PDFs and text files", &types)
        .pick_files(move |files| {
            let _ = sender.send(files);
        });
    let Some(files) = receiver.await.ok().flatten() else {
        return Ok(None);
    };
    let paths: Vec<PathBuf> = files.into_iter().filter_map(|file| file.into_path().ok()).collect();
    let store = store.inner().clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut picked = Picked {
            added: Vec::new(),
            refused: Vec::new(),
        };
        for path in paths {
            let name = display_name(&path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
            match store.add_file(draft, &path) {
                Ok(attachment) => picked.added.push(attachment),
                Err(failure) => picked.refused.push(Refused {
                    name,
                    message: failure.message,
                }),
            }
        }
        picked
    })
    .await
    .map_err(|_| storage())?;
    Ok(Some(picked))
}

#[tauri::command]
pub async fn attachment_remove(store: State<'_, Arc<Store>>, draft: Uuid, id: String) -> Result<(), Failure> {
    store.remove(draft, &id)
}

/// An image's bytes, for its thumbnail; `owner` is the thread it was sent to or the draft it waits in.
#[tauri::command]
pub async fn attachment_preview(store: State<'_, Arc<Store>>, owner: Uuid, id: String) -> Result<Response, Failure> {
    let store = store.inner().clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || store.preview(owner, &id))
        .await
        .map_err(|_| storage())??;
    Ok(Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";

    fn store() -> (Store, PathBuf) {
        let root = std::env::temp_dir().join(format!("vix-attachments-{}", Uuid::new_v4()));
        (Store::new(root.join("Attachments")), root)
    }

    #[test]
    fn a_pasted_image_is_kept_under_rusts_own_name() {
        let (store, root) = store();
        let draft = Uuid::new_v4();
        let added = store.add(draft, "Screenshot 2026-12-19 at 10.41.02.png", PNG).unwrap();
        assert_eq!(added.kind, Kind::Image);
        assert_eq!(added.name, "Screenshot 2026-12-19 at 10.41.02.png");
        assert_eq!(added.size, PNG.len() as u64);
        assert!(
            added.id.starts_with("screenshot-2026-12-19-at-10-41-02-") && added.id.ends_with(".png"),
            "{}",
            added.id
        );
        valid_id(&added.id).unwrap();
        assert_eq!(
            fs::read(root.join("Attachments/drafts").join(draft.to_string()).join(&added.id)).unwrap(),
            PNG
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: PathBuf| fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(root.join("Attachments/drafts").join(draft.to_string())), 0o700);
            assert_eq!(mode(root.join("Attachments/drafts").join(draft.to_string()).join(&added.id)), 0o600);
        }
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn names_never_reach_outside_the_folder() {
        let (store, root) = store();
        let draft = Uuid::new_v4();
        // The person's name is only shown; Rust's name never carries a step up or a separator.
        for name in [
            "../../etc/passwd.txt",
            "..\\..\\boot.txt",
            "/abs/notes.md",
            "a/../../b.md",
            ".hidden.txt",
        ] {
            let added = store.add(draft, name, b"words").unwrap();
            assert!(
                !added.id.contains('/') && !added.id.contains('\\') && !added.id.contains(".."),
                "{name} → {}",
                added.id
            );
            assert!(!added.name.contains('/') && !added.name.contains('\\'), "{name} → {}", added.name);
            assert!(root.join("Attachments/drafts").join(draft.to_string()).join(&added.id).is_file());
        }
        // Ids the webview sends back are checked before any path is made of them.
        for id in [
            "../x.png", "a/b.png", "x.png/..", "..png", "x.exe", "X-1.png", "-x.png", "x.y.png", "", "x",
        ] {
            assert_eq!(valid_id(id).unwrap_err().reason, "invalidInput", "{id}");
            assert!(store.remove(draft, id).is_err(), "{id}");
            assert!(store.preview(draft, id).is_err(), "{id}");
            let placed = store.place(
                &[AttachmentRef {
                    draft,
                    id: id.into(),
                    approved: false,
                }],
                Uuid::new_v4(),
            );
            assert!(placed.is_err(), "{id}");
        }
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn type_size_and_content_are_checked() {
        let (store, root) = store();
        let draft = Uuid::new_v4();
        let reason = |name: &str, bytes: &[u8]| store.add(draft, name, bytes).unwrap_err().reason;
        assert_eq!(reason("app.exe", b"MZ"), "attachmentType");
        assert_eq!(reason("noextension", b"x"), "attachmentType");
        assert_eq!(reason("shot.png", b""), "attachmentEmpty");
        assert_eq!(reason("shot.png", b"not a png"), "attachmentContent");
        assert_eq!(reason("doc.pdf", b"hello"), "attachmentContent");
        assert_eq!(reason("binary.txt", b"a\0b"), "attachmentContent");
        let big = vec![b'a'; MAX_BYTES as usize + 1];
        assert_eq!(reason("big.txt", &big), "attachmentTooLarge");
        assert_eq!(store.add(draft, "photo.JPEG", &[0xFF, 0xD8, 0xFF, 0xE0]).unwrap().kind, Kind::Image);
        assert_eq!(store.add(draft, "anim.gif", b"GIF89a....").unwrap().kind, Kind::Image);
        assert_eq!(store.add(draft, "pic.webp", b"RIFF\0\0\0\0WEBPVP8 ").unwrap().kind, Kind::Image);
        assert_eq!(store.add(draft, "spec.pdf", b"%PDF-1.7").unwrap().kind, Kind::File);
        assert_eq!(
            store.add(draft, "notes.md", "# Notes · ünïcode".as_bytes()).unwrap().kind,
            Kind::File
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_message_takes_ten_attachments_and_fifty_megabytes() {
        let (store, root) = store();
        let draft = Uuid::new_v4();
        for n in 0..MAX_COUNT {
            store.add(draft, &format!("n{n}.txt"), b"x").unwrap();
        }
        assert_eq!(store.add(draft, "eleven.txt", b"x").unwrap_err().reason, "attachmentTooMany");

        let heavy = Uuid::new_v4();
        let chunk = vec![b'a'; MAX_BYTES as usize];
        store.add(heavy, "a.txt", &chunk).unwrap();
        store.add(heavy, "b.txt", &chunk).unwrap();
        assert_eq!(store.add(heavy, "c.txt", &chunk).unwrap_err().reason, "attachmentTotal");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_sent_message_places_copies_in_the_threads_folder() {
        let (store, root) = store();
        let draft = Uuid::new_v4();
        let thread = Uuid::new_v4();
        let shot = store.add(draft, "shot.png", PNG).unwrap();
        let notes = store.add(draft, "notes.md", b"# Notes").unwrap();
        let refs = [
            AttachmentRef {
                draft,
                id: shot.id.clone(),
                approved: false,
            },
            AttachmentRef {
                draft,
                id: notes.id.clone(),
                approved: false,
            },
        ];
        let placed = store.place(&refs, thread).unwrap();
        let folder = root.join("Attachments").join(thread.to_string());
        assert_eq!(
            placed,
            [folder.join(&shot.id), folder.join(&notes.id)].map(|p| p.to_string_lossy().into_owned())
        );
        assert_eq!(fs::read(&placed[0]).unwrap(), PNG);
        // Placing again (a retried start) keeps one copy; the preview reads the thread's copy, images only.
        assert_eq!(store.place(&refs, thread).unwrap(), placed);
        assert_eq!(store.preview(thread, &shot.id).unwrap(), PNG);
        assert_eq!(store.preview(draft, &shot.id).unwrap(), PNG);
        assert!(store.preview(thread, &notes.id).is_err());
        // Twice in one message, a missing one, and another draft's name are refused.
        assert!(store.place(&[refs[0].clone(), refs[0].clone()], Uuid::new_v4()).is_err());
        let gone = AttachmentRef {
            draft,
            id: "gone-12345678.png".into(),
            approved: false,
        };
        assert_eq!(store.place(&[gone], Uuid::new_v4()).unwrap_err().reason, "attachmentMissing");
        let elsewhere = AttachmentRef {
            draft: Uuid::new_v4(),
            id: shot.id.clone(),
            approved: false,
        };
        assert_eq!(store.place(&[elsewhere], Uuid::new_v4()).unwrap_err().reason, "attachmentMissing");
        // Sent: the draft goes; the lane's copies stay until the lane goes.
        store.discard(&refs);
        assert!(!root.join("Attachments/drafts").join(draft.to_string()).exists());
        assert_eq!(store.preview(thread, &shot.id).unwrap(), PNG);
        store.forget_thread(thread);
        assert!(!folder.exists());
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_put_in_the_drafts_place_is_never_followed() {
        let (store, root) = store();
        let draft = Uuid::new_v4();
        let outside = root.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secret-12345678.txt"), b"secret").unwrap();
        fs::create_dir_all(root.join("Attachments/drafts")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("Attachments/drafts").join(draft.to_string())).unwrap();
        assert_eq!(store.add(draft, "x.txt", b"x").unwrap_err().reason, "attachmentStorage");
        // A file that is a link is no attachment either.
        let real = Uuid::new_v4();
        store.add(real, "x.txt", b"x").unwrap();
        let folder = root.join("Attachments/drafts").join(real.to_string());
        std::os::unix::fs::symlink(outside.join("secret-12345678.txt"), folder.join("link-12345678.txt")).unwrap();
        let link = AttachmentRef {
            draft: real,
            id: "link-12345678.txt".into(),
            approved: false,
        };
        assert_eq!(store.place(&[link], Uuid::new_v4()).unwrap_err().reason, "attachmentMissing");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn old_drafts_are_swept() {
        let (store, root) = store();
        let draft = Uuid::new_v4();
        store.add(draft, "x.txt", b"x").unwrap();
        store.sweep(SystemTime::now());
        assert!(root.join("Attachments/drafts").join(draft.to_string()).exists());
        store.sweep(SystemTime::now() + DRAFT_AGE + Duration::from_secs(60));
        assert!(!root.join("Attachments/drafts").join(draft.to_string()).exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn header_names_are_percent_decoded() {
        assert_eq!(percent_decoded("Screenshot%202026.png").as_deref(), Some("Screenshot 2026.png"));
        assert_eq!(percent_decoded("%C3%BCber.md").as_deref(), Some("über.md"));
        assert_eq!(percent_decoded("bad%2"), None);
        assert_eq!(percent_decoded("bad%zz"), None);
        assert_eq!(percent_decoded("%FF"), None);
    }

    #[test]
    fn only_text_and_code_are_read_for_secrets() {
        for id in ["notes-12345678.md", "main-12345678.rs", "page-12345678.svg", "data-12345678.json"] {
            assert!(is_scanned(id), "{id}");
        }
        for id in ["shot-12345678.png", "paper-12345678.pdf", "noext", "x.exe"] {
            assert!(!is_scanned(id), "{id}");
        }
    }

    #[test]
    fn findings_are_checked_and_never_carry_more_than_the_file_kind_and_line() {
        let value = serde_json::json!([
            {"file":"notes-12345678.md","kind":"github_token","confidence":"high","line":4,"match":"ghp_example"},
            {"file":"notes-12345678.md","kind":"github_token","confidence":"high","line":-1},
        ]);
        let found = secrets_from(Some(&value));
        assert_eq!(
            serde_json::to_value(&found).unwrap(),
            serde_json::json!([
                {"file":"notes-12345678.md","kind":"github_token","confidence":"high","line":4}
            ])
        );
        assert!(secrets_from(None).is_empty());
        assert!(secrets_from(Some(&serde_json::json!({"file":"a"}))).is_empty());
    }

    #[test]
    fn display_names_are_one_line_and_bounded() {
        assert_eq!(display_name("a/b/c.png"), "c.png");
        assert_eq!(display_name("line\nbreak.txt"), "linebreak.txt");
        assert_eq!(display_name(""), "Attachment");
        assert_eq!(display_name(&"x".repeat(500)).chars().count(), NAME_CHARS);
        assert_eq!(stem("Ünïcode Résumé!!.pdf"), "n-code-r-sum");
        assert_eq!(stem("!!!.png"), "attachment");
        assert_eq!(stem(&"A".repeat(100)).len(), STEM_CHARS);
    }
}
