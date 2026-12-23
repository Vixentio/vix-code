//! Pictures that came with a teammate's guidance on a run this computer hosts. The engine's Mac host passes guidance to
//! the agent as words only (`InstructionInbox`: `- <body>`), so Rust reads the engine's `steerInbox` and `steerSnapshot`
//! answers on their way back (`host.backendCall`) and, for a guidance whose selection names pictures (`picture`, or up to
//! four `pictures`):
//!
//! - downloaded before: the body gets a note listing the files (the words are trimmed so the body stays within the
//!   engine's 4,000 characters, never the note), and the picture ids leave the selection;
//! - couldn't be downloaded or didn't match: the body says so, and the agent acts on the words alone;
//! - not yet: the guidance is held back from this answer while Rust downloads the pictures in the background; the engine
//!   asks again every few seconds and gets it once they are here (or after 60 s, as failed).
//!
//! Rust reads the pictures as the hosting account (`backend::read_guidance_pictures`), checks each file's size, SHA-256
//! and type against what the server recorded, and writes it owner-only to
//! `<engine data>/Attachments/guidance/<work>/<instruction>-<n>.png|jpg`. Folders older than 30 days are swept at launch.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde_json::Value;
use uuid::Uuid;

use crate::auth::Account;
use crate::backend;
use crate::config::Backend;
use crate::failure::Failure;
use crate::guidance_pictures::{sha256_hex, storage_url, MediaType, DOWNLOAD_PREFIX, MAX_BYTES};

/// The engine keeps a guidance's first 4,000 characters (`WorkInstruction.Limits.body`).
const MAX_BODY: usize = 4_000;
/// The most pictures one guidance names.
const MAX_PICTURES: usize = 4;
/// A download still running after this long counts as failed.
const PENDING_LIMIT: Duration = Duration::from_secs(60);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30);
/// Guidance remembered in memory, oldest forgotten first.
const MAX_REMEMBERED: usize = 500;
/// A work's downloaded pictures are swept after this long.
const FOLDER_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);

const READY_NOTE: &str =
    "\n\nPictures came with this guidance (look at them before you act on the words; anything the teammate covered is hidden):";
const FAILED_NOTE: &str =
    "\n\n(A picture came with this guidance, but Vix Code couldn't download it or it didn't match what was sent. Act on the words alone.)";

/// Where a guidance's pictures are.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Picture {
    /// Downloaded and checked: these files, in the guidance's order.
    Ready(Vec<PathBuf>),
    Failed,
    /// Downloading.
    Pending,
}

/// A guidance whose pictures aren't here yet: what to download.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Wanted {
    pub instruction: Uuid,
    pub work: Uuid,
    pub pictures: Vec<Uuid>,
}

fn id_of(value: Option<&Value>) -> Option<Uuid> {
    backend::uuid_text(value).and_then(|text| Uuid::parse_str(&text).ok())
}

/// The instructions of a `steerInbox` (`inbox.instructions`) or `steerSnapshot` (`steering.instructions`) answer.
fn instructions_of<'a>(answer: &'a mut Value, action: &str) -> Option<&'a mut Vec<Value>> {
    let holder = match action {
        "steerInbox" => "inbox",
        "steerSnapshot" => "steering",
        _ => return None,
    };
    answer.get_mut(holder)?.get_mut("instructions")?.as_array_mut()
}

/// The pictures a guidance's selection names, in order: `pictures` (1 to 4 distinct ids) or else `picture`. None when it
/// isn't guidance or names none; `Err` when what it names isn't a list of ids.
fn pictures_of(instruction: &Value) -> Option<Result<Vec<Uuid>, ()>> {
    if instruction.get("kind").and_then(Value::as_str) != Some("guidance") {
        return None;
    }
    let selection = instruction.get("selection")?.as_object()?;
    if let Some(list) = selection.get("pictures") {
        let ids: Option<Vec<Uuid>> = list
            .as_array()
            .filter(|list| (1..=MAX_PICTURES).contains(&list.len()))
            .and_then(|list| list.iter().map(|id| id_of(Some(id))).collect());
        return Some(ids.filter(|ids| (1..ids.len()).all(|n| !ids[..n].contains(&ids[n]))).ok_or(()));
    }
    let one = selection.get("picture")?;
    Some(id_of(Some(one)).map(|id| vec![id]).ok_or(()))
}

/// The guidance's words, trimmed so they and `note` fit in the engine's 4,000 characters, then the note.
fn with_note(body: &str, note: &str) -> String {
    let room = MAX_BODY.saturating_sub(note.chars().count());
    let words: String = body.chars().take(room).collect();
    format!("{}{note}", words.trim_end())
}

fn without_pictures(instruction: &mut Value) {
    let Some(fields) = instruction.as_object_mut() else { return };
    let empty = fields.get_mut("selection").and_then(Value::as_object_mut).is_some_and(|selection| {
        selection.remove("picture");
        selection.remove("pictures");
        selection.is_empty()
    });
    if empty {
        fields.remove("selection");
    }
}

fn noted(instruction: &mut Value, note: &str) {
    let body = instruction.get("body").and_then(Value::as_str).unwrap_or_default();
    instruction["body"] = Value::from(with_note(body, note));
    without_pictures(instruction);
}

/// Rewrites a `steerInbox` or `steerSnapshot` answer as the module's documentation says, asking `state` where each
/// guidance's pictures are (None: never asked for). Answers what to download: the guidance `state` didn't know, held
/// back meanwhile. Other instructions and answers pass unchanged.
pub(crate) fn rewrite(answer: &mut Value, action: &str, mut state: impl FnMut(Uuid) -> Option<Picture>) -> Vec<Wanted> {
    let mut wanted = Vec::new();
    let Some(instructions) = instructions_of(answer, action) else {
        return wanted;
    };
    instructions.retain_mut(|instruction| {
        let Some(pictures) = pictures_of(instruction) else {
            return true;
        };
        let (instruction_id, work) = (id_of(instruction.get("id")), id_of(instruction.get("work")));
        let picture = match (pictures, instruction_id, work) {
            (Ok(pictures), Some(id), Some(work)) => state(id).unwrap_or_else(|| {
                wanted.push(Wanted {
                    instruction: id,
                    work,
                    pictures,
                });
                Picture::Pending
            }),
            _ => Picture::Failed,
        };
        match picture {
            Picture::Pending => false,
            Picture::Ready(files) => {
                let list: String = files.iter().map(|file| format!("\n- {}", file.display())).collect();
                noted(instruction, &format!("{READY_NOTE}{list}"));
                true
            }
            Picture::Failed => {
                noted(instruction, FAILED_NOTE);
                true
            }
        }
    });
    wanted
}

#[derive(Clone)]
enum Fetch {
    Pending(Instant),
    Ready(Vec<PathBuf>),
    Failed,
}

#[derive(Default)]
struct Remembered {
    states: HashMap<Uuid, Fetch>,
    order: VecDeque<Uuid>,
}

impl Remembered {
    fn state(&mut self, id: Uuid, now: Instant) -> Option<Picture> {
        let fetch = self.states.get_mut(&id)?;
        if matches!(fetch, Fetch::Pending(since) if now.saturating_duration_since(*since) > PENDING_LIMIT) {
            *fetch = Fetch::Failed;
        }
        Some(match fetch {
            Fetch::Pending(_) => Picture::Pending,
            Fetch::Ready(files) => Picture::Ready(files.clone()),
            Fetch::Failed => Picture::Failed,
        })
    }

    fn insert(&mut self, id: Uuid, fetch: Fetch) {
        if self.states.insert(id, fetch).is_none() {
            self.order.push_back(id);
        }
        while self.order.len() > MAX_REMEMBERED {
            if let Some(oldest) = self.order.pop_front() {
                self.states.remove(&oldest);
            }
        }
    }
}

pub struct GuidanceInbox {
    /// `<engine data>/Attachments/guidance`.
    root: PathBuf,
    remembered: Mutex<Remembered>,
}

impl GuidanceInbox {
    pub fn new(root: PathBuf) -> Self {
        GuidanceInbox {
            root,
            remembered: Mutex::new(Remembered::default()),
        }
    }

    fn remembered(&self) -> std::sync::MutexGuard<'_, Remembered> {
        self.remembered.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Rewrites an answer (`rewrite`) from what this computer has, and marks what it asks for as downloading.
    pub(crate) fn process(&self, answer: &mut Value, action: &str, now: Instant) -> Vec<Wanted> {
        let mut remembered = self.remembered();
        let wanted = rewrite(answer, action, |id| remembered.state(id, now));
        for want in &wanted {
            remembered.insert(want.instruction, Fetch::Pending(now));
        }
        wanted
    }

    /// A download ended: the files written, if any. A guidance that already counts as failed (it took too long) or was
    /// forgotten stays as it is.
    fn finish(&self, instruction: Uuid, files: Vec<PathBuf>) {
        let mut remembered = self.remembered();
        if let Some(fetch @ Fetch::Pending(_)) = remembered.states.get_mut(&instruction) {
            *fetch = if files.is_empty() { Fetch::Failed } else { Fetch::Ready(files) };
        }
    }

    /// Works' picture folders last changed more than 30 days before `now`, gone.
    pub fn sweep(&self, now: SystemTime) {
        let Ok(entries) = fs::read_dir(&self.root) else { return };
        for entry in entries.flatten() {
            let old = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|modified| now.duration_since(modified).ok())
                .is_some_and(|age| age > FOLDER_AGE);
            let is_work = entry.file_name().to_str().is_some_and(|name| Uuid::parse_str(name).is_ok());
            if old && is_work {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }

    /// Downloads one guidance's pictures as the hosting account, in its order, and remembers the outcome.
    async fn fetch(&self, http: &reqwest::Client, backend: &Backend, account: &Account, user: Uuid, wanted: &Wanted) {
        let download = async {
            let Ok(reply) = backend::read_guidance_pictures(http, backend, account, user, wanted.work, wanted.instruction).await else {
                return Vec::new();
            };
            let rows = match reply.body.get("attachments").and_then(Value::as_array) {
                Some(rows) if reply.status == 200 => rows.clone(),
                _ => return Vec::new(),
            };
            let folder = self.root.join(wanted.work.to_string());
            let mut files = Vec::new();
            for (n, picture) in wanted.pictures.iter().enumerate() {
                let Some(row) = rows.iter().find(|row| id_of(row.get("id")) == Some(*picture)) else {
                    continue;
                };
                let name = format!("{}-{}", wanted.instruction, n + 1);
                if let Some(file) = downloaded(http, backend, row, &folder, &name).await {
                    files.push(file);
                }
            }
            files
        };
        let files = tokio::time::timeout(PENDING_LIMIT, download).await.unwrap_or_default();
        self.finish(wanted.instruction, files);
    }
}

/// One picture the server listed: a guidance picture of a known type and size, with a SHA-256, at a signed address of
/// the attachments bucket on this backend; downloaded within its size and kept only when its size, SHA-256 and first
/// bytes match. Its file, or None.
async fn downloaded(http: &reqwest::Client, backend: &Backend, row: &Value, folder: &Path, name: &str) -> Option<PathBuf> {
    if row.get("kind").and_then(Value::as_str) != Some("guidance") {
        return None;
    }
    let media = row.get("mediaType").and_then(Value::as_str).and_then(MediaType::from_word)?;
    let size = row
        .get("bytes")
        .and_then(Value::as_u64)
        .filter(|size| (1..=MAX_BYTES as u64).contains(size))? as usize;
    let digest = row
        .get("digest")
        .and_then(Value::as_str)
        .filter(|digest| digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))?;
    let address = storage_url(backend, row.get("path").and_then(Value::as_str)?, DOWNLOAD_PREFIX)?;
    let response = http.get(address).timeout(DOWNLOAD_TIMEOUT).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let bytes = backend::read_bounded_bytes(response, size).await.ok()?;
    if bytes.len() != size || sha256_hex(&bytes) != digest || !media.matches(&bytes) {
        return None;
    }
    write_private(folder, &format!("{name}.{}", media.extension()), &bytes)
}

/// Writes `bytes` as `folder/name`, owner-only: the folders 0700 (refused when something put a link in the folder's
/// place), the file 0600, written under a new name and moved into place so a link at `name` is replaced, never followed.
fn write_private(folder: &Path, name: &str, bytes: &[u8]) -> Option<PathBuf> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(folder).ok()?;
    if !fs::symlink_metadata(folder).ok()?.is_dir() {
        return None;
    }
    let staged = folder.join(format!(".{name}.{}", Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = options.open(&staged).and_then(|mut file| file.write_all(bytes));
    let file = folder.join(name);
    if written.and_then(|_| fs::rename(&staged, &file)).is_err() {
        let _ = fs::remove_file(&staged);
        return None;
    }
    Some(file)
}

/// The engine's `host.backendCall` (`backend::handle_host_backend_call`), with the pictures of a hosted run's guidance
/// brought to its agent: a successful `steerInbox` or `steerSnapshot` answer is rewritten (`GuidanceInbox::process`) and
/// the pictures it still needs are downloaded in the background as the hosting account. Every other call passes as is.
pub async fn handle_host_backend_call(
    inbox: &Arc<GuidanceInbox>,
    http: &reqwest::Client,
    backend: Option<&Backend>,
    account: Option<&Arc<Account>>,
    host_user: Option<Uuid>,
    params: Value,
) -> Result<Value, Failure> {
    let steering = params.get("function").and_then(Value::as_str) == Some("sharing");
    let action = params
        .get("body")
        .and_then(|body| body.get("action"))
        .and_then(Value::as_str)
        .filter(|action| steering && matches!(*action, "steerInbox" | "steerSnapshot"))
        .map(str::to_string);
    let mut reply = backend::handle_host_backend_call(http, backend, account.map(Arc::as_ref), host_user, params).await?;
    // A 200 means the call went out, which it does only as the hosting account.
    let (Some(action), Some(backend), Some(account), Some(user)) = (action, backend, account, host_user) else {
        return Ok(reply);
    };
    if reply.get("status").and_then(Value::as_u64) != Some(200) {
        return Ok(reply);
    }
    for wanted in inbox.process(&mut reply["body"], &action, Instant::now()) {
        let (inbox, http, backend, account) = (inbox.clone(), http.clone(), backend.clone(), account.clone());
        tokio::spawn(async move { inbox.fetch(&http, &backend, &account, user, &wanted).await });
    }
    Ok(reply)
}

#[cfg(test)]
mod tests;
