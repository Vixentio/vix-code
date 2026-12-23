//! A review may reverse the lane's own text edits. The renderer supplies a comparison, never a Git command,
//! root or trusted patch. Rewind's preview checks both the idle state and the agent's last write.
//!
//! An engine with `revertFileV1` writes the file itself, from the content worked out here, so its record of the lane's
//! change follows and Publish has the revert at once; it makes its own checks of the path, the lane and the file. An
//! older engine never hears of the write: the file is changed here, and Publish waits for the agent.
use super::{allowed, checked_copy, compare, contents, git, regular, View, BYTES};
use crate::{
    commands::{change_path, AppState},
    engine::Session,
    failure::Failure,
    features::Availability,
    terminal::Terminals,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use ring::digest::{digest, SHA256};
use serde::Deserialize;
use serde_json::json;
use std::{collections::BTreeMap, fs, io::Write, path::Path, sync::Arc, time::Duration};
use tauri::State;
use uuid::Uuid;

fn changed() -> Failure {
    Failure::new("changedSince", "This file changed since you opened it. Refresh, then try again.")
}

fn invalid() -> Failure {
    Failure::invalid("This change can’t be reverted safely.")
}

fn snapshot(root: &Path, path: &str) -> Result<Option<Vec<u8>>, Failure> {
    checked_copy(root)?;
    if !allowed(path) || path.chars().any(char::is_control) || path.trim() != path {
        return Err(invalid());
    }
    let file = root.join(path);
    let parent = file.parent().ok_or_else(invalid)?;
    if dunce::canonicalize(parent).ok().as_deref() != Some(parent) {
        return Err(invalid());
    }
    match file.symlink_metadata() {
        Ok(_) => contents(root, path).map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(invalid()),
    }
}

// Discard all file headers, including Git's paths, modes and extended headers. Each body must consume
// exactly its declared old and new line counts. No second patch or unchecked filename reaches Git.
fn hunks(diff: &str) -> Result<Vec<&str>, Failure> {
    let mut chunks = Vec::new();
    let mut start = None;
    let mut counts = (0usize, 0usize);
    let count = |s: &str, sign: char| {
        let range = s.strip_prefix(sign).ok_or_else(invalid)?;
        let (offset, n) = range.split_once(',').unwrap_or((range, "1"));
        offset.parse::<u32>().map_err(|_| invalid())?;
        n.parse::<usize>().map_err(|_| invalid())
    };
    let mut offset = 0;
    for line in diff.split_inclusive('\n') {
        if line.starts_with("@@ ") {
            if counts != (0, 0) {
                return Err(invalid());
            }
            if let Some(at) = start.replace(offset) {
                chunks.push(&diff[at..offset]);
            }
            let mut fields = line.split_ascii_whitespace().skip(1);
            counts = (
                count(fields.next().ok_or_else(invalid)?, '-')?,
                count(fields.next().ok_or_else(invalid)?, '+')?,
            );
            if fields.next() != Some("@@") {
                return Err(invalid());
            }
        } else if start.is_some() && line != "\\ No newline at end of file\n" {
            let marker = line.as_bytes()[0];
            if !matches!(marker, b' ' | b'-' | b'+') {
                return Err(invalid());
            }
            if marker != b'+' {
                counts.0 = counts.0.checked_sub(1).ok_or_else(invalid)?;
            }
            if marker != b'-' {
                counts.1 = counts.1.checked_sub(1).ok_or_else(invalid)?;
            }
        }
        offset += line.len();
    }
    if counts != (0, 0) {
        return Err(invalid());
    }
    chunks.push(&diff[start.ok_or_else(invalid)?..]);
    Ok(chunks)
}

// Git works on a private copy under a constant name. It cannot use the lane's index, hooks, attributes
// or filters, and a failed patch cannot leave a partially rewritten file in the lane.
fn reversed(before: Option<&[u8]>, diff: &str, hunk: Option<usize>, change: &str) -> Result<Option<Vec<u8>>, Failure> {
    let parts = hunks(diff)?;
    let body = match hunk {
        Some(i) => parts.get(i).ok_or_else(invalid)?.to_string(),
        None => parts.concat(),
    };
    let headers = match change {
        "modified" if before.is_some() => "--- a/content\n+++ b/content\n",
        "created" if before.is_some() && parts.len() == 1 => "--- /dev/null\n+++ b/content\n",
        "deleted" if before.is_none() && parts.len() == 1 => "--- a/content\n+++ /dev/null\n",
        _ => return Err(changed()),
    };
    let view = View::new(&"0".repeat(40))?;
    let file = view.dir.join("content");
    if let Some(bytes) = before {
        fs::write(&file, bytes).map_err(|_| invalid())?;
    }
    let patch = view.dir.join("patch");
    fs::write(&patch, format!("{headers}{body}")).map_err(|_| invalid())?;
    let status = git(&view.dir)
        .env("GIT_CEILING_DIRECTORIES", &view.dir)
        .args(["apply", "--no-index", "-R", "--whitespace=nowarn", "-"])
        .stdin(fs::File::open(patch).map_err(|_| invalid())?)
        .status()
        .map_err(|_| invalid())?;
    if !status.success() {
        return Err(changed());
    }
    if change == "created" && !file.exists() {
        return Ok(None);
    }
    let bytes = fs::read(file).map_err(|_| invalid())?;
    if bytes.len() > BYTES || change == "created" {
        return Err(invalid());
    }
    Ok(Some(bytes))
}

// Keep mutations relative to the opened directory. A concurrent replacement of a parent with a
// symlink must never redirect a rename, link or cleanup outside the copy.
#[cfg(unix)]
mod directory {
    use super::*;
    use std::ffi::CString;
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

    pub(super) struct Directory(fs::File);

    impl Directory {
        pub(super) fn open(parent: &Path) -> Result<Self, Failure> {
            #[cfg(not(target_os = "macos"))]
            let flags = libc::O_DIRECTORY | libc::O_NOFOLLOW;
            #[cfg(target_os = "macos")]
            let flags = libc::O_DIRECTORY | libc::O_NOFOLLOW_ANY;
            let dir = fs::OpenOptions::new()
                .read(true)
                .custom_flags(flags)
                .open(parent)
                .map_err(|_| invalid())?;
            let opened = dir.metadata().map_err(|_| invalid())?;
            let named = parent.symlink_metadata().map_err(|_| invalid())?;
            if (opened.dev(), opened.ino()) != (named.dev(), named.ino()) || dunce::canonicalize(parent).ok().as_deref() != Some(parent) {
                return Err(invalid());
            }
            Ok(Self(dir))
        }

        pub(super) fn create(&self, name: &str) -> Result<fs::File, Failure> {
            let name = CString::new(name).map_err(|_| invalid())?;
            let flags = libc::O_CREAT | libc::O_EXCL | libc::O_WRONLY | libc::O_CLOEXEC | libc::O_NOFOLLOW;
            // SAFETY: The directory and single-component name live through the call. A successful
            // openat transfers a new descriptor to File exactly once.
            unsafe {
                let fd = libc::openat(self.0.as_raw_fd(), name.as_ptr(), flags, 0o600 as libc::c_int);
                if fd < 0 {
                    return Err(invalid());
                }
                Ok(fs::File::from_raw_fd(fd))
            }
        }

        pub(super) fn move_file(&self, from: &str, to: &str, link: bool) -> Result<(), Failure> {
            let fd = self.0.as_raw_fd();
            let from = CString::new(from).map_err(|_| invalid())?;
            let to = CString::new(to).map_err(|_| invalid())?;
            // SAFETY: Both names and the directory descriptor remain valid throughout the call.
            let result = unsafe {
                if link {
                    libc::linkat(fd, from.as_ptr(), fd, to.as_ptr(), 0)
                } else {
                    libc::renameat(fd, from.as_ptr(), fd, to.as_ptr())
                }
            };
            if result == 0 {
                Ok(())
            } else {
                Err(changed())
            }
        }

        pub(super) fn remove(&self, name: &str) {
            if let Ok(name) = CString::new(name) {
                // SAFETY: The name and directory descriptor outlive unlinkat.
                unsafe {
                    libc::unlinkat(self.0.as_raw_fd(), name.as_ptr(), 0);
                }
            }
        }
    }
}

#[cfg(not(unix))]
mod directory {
    use super::*;

    pub(super) struct Directory(std::path::PathBuf);

    impl Directory {
        pub(super) fn open(parent: &Path) -> Result<Self, Failure> {
            Ok(Self(parent.to_owned()))
        }

        pub(super) fn create(&self, name: &str) -> Result<fs::File, Failure> {
            fs::File::create_new(self.0.join(name)).map_err(|_| invalid())
        }

        pub(super) fn move_file(&self, from: &str, to: &str, link: bool) -> Result<(), Failure> {
            let (from, to) = (self.0.join(from), self.0.join(to));
            if link { fs::hard_link(from, to) } else { fs::rename(from, to) }.map_err(|_| changed())
        }

        pub(super) fn remove(&self, name: &str) {
            let _ = fs::remove_file(self.0.join(name));
        }
    }
}

/// What the file holds without the chosen lines, while it's still what the person looked at.
fn reversal(
    root: &Path,
    path: &str,
    expected: Option<&[u8]>,
    diff: &str,
    hunk: Option<usize>,
    change: &str,
) -> Result<Option<Vec<u8>>, Failure> {
    if snapshot(root, path)?.as_deref() != expected {
        return Err(changed());
    }
    reversed(expected, diff, hunk, change)
}

fn reverse(
    root: &Path,
    path: &str,
    expected: Option<&[u8]>,
    diff: &str,
    hunk: Option<usize>,
    change: &str,
) -> Result<Option<Vec<u8>>, Failure> {
    let after = reversal(root, path, expected, diff, hunk, change)?;
    install(root, path, expected, after, snapshot)
}

/// Replace an existing snapshot or restore it if another writer got there first.
pub(crate) fn install(
    root: &Path,
    path: &str,
    expected: Option<&[u8]>,
    after: Option<Vec<u8>>,
    snapshot: impl Fn(&Path, &str) -> Result<Option<Vec<u8>>, Failure>,
) -> Result<Option<Vec<u8>>, Failure> {
    let target = root.join(path);
    let parent = target.parent().ok_or_else(invalid)?;
    let dir = directory::Directory::open(parent)?;
    let name = target.file_name().and_then(|n| n.to_str()).ok_or_else(invalid)?;
    let temporary = format!(".vix-revert-{}", Uuid::new_v4());
    if let Some(bytes) = &after {
        let mut file = dir.create(&temporary)?;
        if let Err(error) = file.write_all(bytes).map_err(|_| invalid()).and_then(|_| {
            if expected.is_some() {
                file.set_permissions(regular(root, path)?.permissions()).map_err(|_| invalid())?;
            }
            Ok(())
        }) {
            dir.remove(&temporary);
            return Err(error);
        }
    }
    // Move the original aside before installing anything. A racing save at the target wins because
    // hard_link never replaces an existing path. Restore the original if the bytes moved were stale.
    let saved = format!(".vix-original-{}", Uuid::new_v4());
    let mut moved = false;
    let result = (|| {
        if snapshot(root, path)?.as_deref() != expected {
            return Err(changed());
        }
        if let Some(bytes) = expected {
            dir.move_file(name, &saved, false)?;
            moved = true;
            let saved_path = parent.join(&saved);
            let relative = saved_path.strip_prefix(root).ok().and_then(Path::to_str).ok_or_else(invalid)?;
            if contents(root, relative).as_deref() != Ok(bytes) {
                return Err(changed());
            }
        }
        if after.is_some() {
            dir.move_file(&temporary, name, true)?;
        }
        Ok(())
    })();
    if after.is_some() {
        dir.remove(&temporary);
    }
    if moved && (result.is_ok() || dir.move_file(&saved, name, true).is_ok()) {
        dir.remove(&saved);
    }
    result.map(|_| after)
}

#[derive(Deserialize)]
pub struct Revert {
    path: String,
    diff: String,
    scope: String,
    turn: Option<u32>,
    hunk: Option<usize>,
}

// A second hunk may follow our own edit, but never another writer's. Keep hashes, not source text.
struct Receipt {
    turn: u32,
    source: ring::digest::Digest,
    after: ring::digest::Digest,
    removed: Vec<usize>,
    base_image: Option<ring::digest::Digest>,
}

type Receipts = BTreeMap<(Uuid, String), Receipt>;
static REVERTS: tokio::sync::Mutex<Receipts> = tokio::sync::Mutex::const_new(BTreeMap::new());

#[tauri::command]
pub async fn thread_revert(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<Terminals>>,
    thread: Uuid,
    edit: Revert,
) -> Result<u32, Failure> {
    let root = terminals.lane_copy(thread).ok_or_else(invalid)?;
    let session = state.engine.session().await?;
    revert_lane(&session, root, thread, edit).await
}

/// Puts the file back as it was before its latest revert. The engine refuses once the agent took another turn or the file
/// changed.
#[tauri::command]
pub async fn thread_undo_revert(state: State<'_, AppState>, thread: Uuid, path: String) -> Result<(), Failure> {
    undo_revert(&state.engine.session().await?, thread, &path).await
}

async fn undo_revert(session: &Session, thread: Uuid, path: &str) -> Result<(), Failure> {
    let path = change_path(path)?;
    if session.features.revert_file != Availability::Available {
        return Err(Failure::new("protocolMismatch", "Update the engine to undo a revert."));
    }
    session
        .request("thread.undoRevert", json!({"thread":thread,"path":path}), WRITE)
        .await
        .map(drop)
}

/// Takes over a file an earlier Vix Code reverted with an engine that never heard of it: the copy has the revert, and the
/// lane's recorded change follows it now. The engine refuses a file the person also edited.
#[tauri::command]
pub async fn thread_carry_revert(state: State<'_, AppState>, thread: Uuid, path: String) -> Result<(), Failure> {
    carry_revert(&state.engine.session().await?, thread, &path).await
}

async fn carry_revert(session: &Session, thread: Uuid, path: &str) -> Result<(), Failure> {
    let path = change_path(path)?;
    if session.features.revert_file != Availability::Available {
        return Err(Failure::new("protocolMismatch", "Update the engine to publish a revert."));
    }
    let turn = session.turns(thread).await?["current"].clone();
    let params = json!({"thread":thread,"path":path,"turn":turn,"written":true});
    session.request("thread.revertFile", params, WRITE).await.map(drop)
}

/// A large lane's checkpoints take a moment to follow.
const WRITE: Option<Duration> = Some(Duration::from_secs(120));

fn sha256(bytes: &[u8]) -> String {
    digest(&SHA256, bytes).as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

async fn revert_lane(session: &Session, root: std::path::PathBuf, thread: Uuid, edit: Revert) -> Result<u32, Failure> {
    let mut receipts = REVERTS.lock().await;
    let Revert {
        path,
        diff,
        scope,
        turn,
        hunk,
    } = edit;
    if diff.len() > 5 * BYTES || diff.contains('\0') {
        return Err(invalid());
    }
    let before = snapshot(&root, &path)?;
    let deadline = Some(Duration::from_secs(30));
    let turns = session.turns(thread).await?;
    let current = turns["current"].as_u64().and_then(|v| u32::try_from(v).ok()).ok_or_else(invalid)?;
    let list = session.request("thread.diff", json!({"thread":thread}), deadline).await?;
    let agent_change = list["files"]
        .as_array()
        .and_then(|items| items.iter().find(|item| item["path"] == path))
        .and_then(|item| item["change"].as_str())
        .ok_or_else(changed)?
        .to_owned();
    let agent = session
        .request("thread.fileDiff", json!({"thread":thread,"path":path}), deadline)
        .await?;
    let change = if scope == "turn" {
        turns["turns"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["number"] == current))
            .and_then(|item| item["files"].as_array())
            .and_then(|files| files.iter().find(|item| item["path"] == path))
            .and_then(|item| item["change"].as_str())
            .ok_or_else(changed)?
            .to_owned()
    } else {
        agent_change
    };
    let answer = match scope.as_str() {
        "base" => compare(&root, Some(&path)).await.map_err(|_| changed())?,
        "turn" if turn == Some(current) => session.turn_file_diff(thread, current, &path).await?,
        "agent" | "whole" => agent.clone(),
        _ => return Err(invalid()),
    };
    if answer["diff"].as_str() != Some(&diff) {
        return Err(changed());
    }
    let key = (thread, path.clone());
    let source = digest(&SHA256, diff.as_bytes());
    let engine_writes = session.features.revert_file == Availability::Available;
    let previous = receipts.get(&key).filter(|record| {
        record.turn == current
            && before
                .as_ref()
                .is_some_and(|bytes| digest(&SHA256, bytes).as_ref() == record.after.as_ref())
    });
    let base_image = previous.and_then(|r| r.base_image);
    if previous.is_some_and(|r| r.source.as_ref() != source.as_ref()) && (scope != "base" || base_image.is_none()) {
        return Err(changed());
    }
    let mut removed = previous
        .filter(|record| record.source.as_ref() == source.as_ref())
        .map(|r| r.removed.clone())
        .unwrap_or_default();
    if hunk.is_some_and(|i| removed.contains(&i)) {
        return Err(changed());
    }
    // Preview checks the engine's own agentPostHash, including edits outside the selected hunk.
    let preview = match session.rewind(thread, 0, true).await {
        // Nothing to compare with after a newer base was merged, or without checkpoints: an engine that writes the file
        // makes this check itself.
        Err(error) if engine_writes && ["checkpointBeforeMerge", "checkpointsUnavailable"].contains(&error.reason.as_str()) => {
            json!({ "restored": [&path] })
        }
        preview => preview?,
    };
    if !preview["restored"].as_array().is_some_and(|files| files.iter().any(|p| p == &path)) && previous.is_none() {
        return Err(changed());
    }
    let agent_diff = agent["diff"].as_str().ok_or_else(invalid)?.to_owned();
    let already = removed.clone();
    let mut params = json!({"thread":thread,"path":path,"turn":current});
    if let Some(bytes) = &before {
        params["before"] = sha256(bytes).into();
    }
    let (after, base_image) = tauri::async_runtime::spawn_blocking(move || {
        // A comparison with main may include changes that predate the lane. Refuse those files.
        let base_image = if scope == "base" {
            let base = reversed(before.as_deref(), &diff, None, &change)?;
            let expected = match base_image {
                Some(previous) => Some(previous),
                None => reversed(before.as_deref(), &agent_diff, None, &change)?.map(|bytes| digest(&SHA256, &bytes)),
            };
            let actual = base.map(|bytes| digest(&SHA256, &bytes));
            if actual.as_ref().map(AsRef::as_ref) != expected.as_ref().map(AsRef::as_ref) {
                return Err(invalid());
            }
            actual
        } else {
            None
        };
        let patch = if !already.is_empty() && hunk.is_none() {
            hunks(&diff)?
                .into_iter()
                .enumerate()
                .filter_map(|(i, part)| (!already.contains(&i)).then_some(part))
                .collect()
        } else {
            diff
        };
        let after = if engine_writes {
            reversal(&root, &path, before.as_deref(), &patch, hunk, &change)
        } else {
            reverse(&root, &path, before.as_deref(), &patch, hunk, &change)
        };
        after.map(|bytes| (bytes, base_image))
    })
    .await
    .map_err(|_| invalid())??;
    receipts.remove(&key);
    if engine_writes {
        match after {
            Some(bytes) => params["content"] = STANDARD.encode(bytes).into(),
            None => params["remove"] = true.into(),
        }
        session.request("thread.revertFile", params, WRITE).await?;
        return Ok(current);
    }
    if let (Some(index), Some(bytes)) = (hunk, after) {
        removed.push(index);
        receipts.insert(
            key,
            Receipt {
                turn: current,
                source,
                after: digest(&SHA256, &bytes),
                removed,
                base_image,
            },
        );
    }
    // This preview makes the tracker scan the external edit. It remains the person's edit on later
    // rewinds. A concurrent engine shutdown must not turn an already installed edit into a retry.
    let _ = session.rewind(thread, current, true).await;
    Ok(current)
}

#[cfg(test)]
mod tests {
    use super::super::tests::Repo;
    use super::*;

    const AFTER: &[u8] = b"new\n2\n3\n4\n5\n6\n7\n8\nlast\n";
    const PATCH: &str = "--- a/file\n+++ b/file\n@@ -1,2 +1,2 @@\n-old\n+new\n 2\n@@ -8,2 +8,2 @@\n 8\n-end\n+last\n";

    #[tokio::test]
    async fn only_the_reviewed_patch_of_an_owned_file_can_be_reverted() {
        use crate::rpc::{result_line, Connection};
        use serde_json::Value;
        use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};
        let repo = Repo::new();
        repo.write("file", AFTER);
        let thread = Uuid::new_v4();
        let (client, server) = duplex(8192);
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
        let session = Session::new(connection, &json!({"capabilities":["checkpointsV1"]}), Default::default());
        let (input, mut output) = split(server);
        let engine = tokio::spawn(async move {
            let mut lines = BufReader::new(input).lines();
            let mut previews = 0;
            while let Ok(Some(line)) = lines.next_line().await {
                let msg: Value = serde_json::from_str(&line).unwrap();
                assert_eq!(msg["params"]["thread"], thread.to_string());
                let answer = match msg["method"].as_str().unwrap() {
                    "thread.turns" => json!({"current": 2}),
                    "thread.diff" => json!({"files":[{"path":"file","change":"modified"}]}),
                    "thread.fileDiff" => json!({"path":"file","diff":PATCH}),
                    "thread.rewind" => {
                        assert_eq!(msg["params"]["preview"], true);
                        previews += 1;
                        if previews == 2 {
                            json!({"restored":["file"]})
                        } else {
                            json!({"restored":[],"kept":["file"]})
                        }
                    }
                    _ => panic!("Unexpected engine call"),
                };
                let response = result_line(&msg["id"], answer).unwrap();
                output.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let edit = |patch: &str, hunk| Revert {
            path: "file".into(),
            scope: "agent".into(),
            turn: None,
            diff: patch.into(),
            hunk,
        };
        for diff in [&PATCH.replace("-old", "-forged"), PATCH] {
            assert_eq!(
                revert_lane(&session, repo.0.clone(), thread, edit(diff, Some(0)))
                    .await
                    .unwrap_err()
                    .reason,
                "changedSince"
            );
            assert_eq!(fs::read(repo.0.join("file")).unwrap(), AFTER);
        }
        assert_eq!(
            revert_lane(&session, repo.0.clone(), thread, edit(PATCH, Some(0))).await.unwrap(),
            2
        );
        let partial = fs::read(repo.0.join("file")).unwrap();
        repo.write("file", b"my later save");
        assert!(revert_lane(&session, repo.0.clone(), thread, edit(PATCH, None)).await.is_err());
        assert_eq!(fs::read(repo.0.join("file")).unwrap(), b"my later save");
        repo.write("file", &partial);
        revert_lane(&session, repo.0.clone(), thread, edit(PATCH, None)).await.unwrap();
        assert_eq!(fs::read(repo.0.join("file")).unwrap(), b"old\n2\n3\n4\n5\n6\n7\n8\nend\n");
        engine.abort();
    }

    /// An engine that says `revertFileV1` writes the file: here it's only worked out, with the hash of what it came from.
    #[tokio::test]
    async fn an_engine_that_follows_reverts_gets_the_content_and_writes_the_file_itself() {
        use crate::rpc::{result_line, Connection};
        use serde_json::Value;
        use std::sync::Mutex;
        use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};
        let repo = Repo::new();
        repo.write("file", AFTER);
        repo.write("new", b"new\n");
        let add = "--- a/new\n+++ b/new\n@@ -0,0 +1 @@\n+new\n";
        let thread = Uuid::new_v4();
        let (client, server) = duplex(8192);
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
        let session = Session::new(
            connection,
            &json!({"capabilities":["checkpointsV1","revertFileV1"]}),
            Default::default(),
        );
        let (input, mut output) = split(server);
        let sent = Arc::new(Mutex::new(Vec::new()));
        let log = sent.clone();
        let engine = tokio::spawn(async move {
            let mut lines = BufReader::new(input).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let msg: Value = serde_json::from_str(&line).unwrap();
                let answer = match msg["method"].as_str().unwrap() {
                    "thread.turns" => json!({"current": 3}),
                    "thread.diff" => json!({"files":[{"path":"file","change":"modified"},{"path":"new","change":"created"}]}),
                    "thread.fileDiff" if msg["params"]["path"] == "new" => json!({"path":"new","diff":add}),
                    "thread.fileDiff" => json!({"path":"file","diff":PATCH}),
                    "thread.rewind" => json!({"restored":["file","new"]}),
                    "thread.revertFile" | "thread.undoRevert" => {
                        log.lock().unwrap().push((msg["method"].clone(), msg["params"].clone()));
                        json!({})
                    }
                    _ => panic!("Unexpected engine call"),
                };
                let response = result_line(&msg["id"], answer).unwrap();
                output.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let edit = |path: &str, diff: &str, hunk| Revert {
            path: path.into(),
            scope: "agent".into(),
            turn: None,
            diff: diff.into(),
            hunk,
        };
        let forged = PATCH.replace("-old", "-forged");
        assert!(revert_lane(&session, repo.0.clone(), thread, edit("file", &forged, Some(0)))
            .await
            .is_err());
        assert!(sent.lock().unwrap().is_empty());
        assert_eq!(
            revert_lane(&session, repo.0.clone(), thread, edit("file", PATCH, Some(0)))
                .await
                .unwrap(),
            3
        );
        revert_lane(&session, repo.0.clone(), thread, edit("new", add, None)).await.unwrap();
        undo_revert(&session, thread, "file").await.unwrap();
        assert!(undo_revert(&session, thread, "../file").await.is_err());
        carry_revert(&session, thread, "file").await.unwrap();
        assert!(carry_revert(&session, thread, "/file").await.is_err());
        let left = b"old\n2\n3\n4\n5\n6\n7\n8\nlast\n";
        assert_eq!(
            *sent.lock().unwrap(),
            [
                (
                    json!("thread.revertFile"),
                    json!({"thread":thread,"path":"file","turn":3,"before":sha256(AFTER),"content":STANDARD.encode(left)})
                ),
                (
                    json!("thread.revertFile"),
                    json!({"thread":thread,"path":"new","turn":3,"before":sha256(b"new\n"),"remove":true})
                ),
                (json!("thread.undoRevert"), json!({"thread":thread,"path":"file"})),
                (
                    json!("thread.revertFile"),
                    json!({"thread":thread,"path":"file","turn":3,"written":true})
                ),
            ]
        );
        // Nothing was written here.
        assert_eq!(fs::read(repo.0.join("file")).unwrap(), AFTER);
        assert_eq!(fs::read(repo.0.join("new")).unwrap(), b"new\n");
        engine.abort();
    }

    #[test]
    fn reversing_a_hunk_keeps_the_other_hunk_and_the_index() {
        let repo = Repo::new();
        repo.write("file", AFTER);
        reverse(&repo.0, "file", Some(AFTER), PATCH, Some(1), "modified").unwrap();
        assert_eq!(fs::read(repo.0.join("file")).unwrap(), b"new\n2\n3\n4\n5\n6\n7\n8\nend\n");
        repo.git(&["diff", "--cached", "--exit-code"]);
    }

    #[test]
    fn reversing_the_file_restores_both_hunks() {
        let repo = Repo::new();
        repo.write("file", AFTER);
        reverse(&repo.0, "file", Some(AFTER), PATCH, None, "modified").unwrap();
        assert_eq!(fs::read(repo.0.join("file")).unwrap(), b"old\n2\n3\n4\n5\n6\n7\n8\nend\n");
    }

    #[test]
    fn later_edits_even_outside_the_hunk_are_kept() {
        let repo = Repo::new();
        let later = b"new\n2\n3\n4\nmy change\n6\n7\n8\nlast\n";
        repo.write("file", later);
        assert_eq!(
            reverse(&repo.0, "file", Some(AFTER), PATCH, Some(0), "modified")
                .unwrap_err()
                .reason,
            "changedSince"
        );
        assert_eq!(fs::read(repo.0.join("file")).unwrap(), later);
    }

    #[test]
    fn unsafe_paths_extra_files_and_invalid_hunks_are_refused() {
        let repo = Repo::new();
        repo.write("file", AFTER);
        for path in ["../file", "/file", ".git/config", ".env", "file\n"] {
            assert!(reverse(&repo.0, path, Some(AFTER), PATCH, None, "modified").is_err());
        }
        assert!(reverse(&repo.0, "file", Some(AFTER), PATCH, Some(2), "modified").is_err());
        assert!(reverse(
            &repo.0,
            "file",
            Some(AFTER),
            &format!("{PATCH}--- a/removed\n+++ b/removed\n@@ -1 +1 @@\n-x\n-remove me\n"),
            None,
            "modified"
        )
        .is_err());
        assert_eq!(fs::read(repo.0.join("file")).unwrap(), AFTER);
        assert_eq!(fs::read(repo.0.join("removed")).unwrap(), b"remove me\n");
    }

    #[cfg(unix)]
    #[test]
    fn linked_files_and_redirected_parents_cannot_reach_another_copy() {
        use std::os::unix::fs::symlink;
        let repo = Repo::new();
        let other = Repo::new();
        other.write("file", AFTER);
        symlink(&other.0, repo.0.join("outside")).unwrap();
        symlink(other.0.join("file"), repo.0.join("linked")).unwrap();
        fs::hard_link(other.0.join("file"), repo.0.join("shared")).unwrap();
        for path in ["outside/file", "linked", "shared"] {
            assert!(reverse(&repo.0, path, Some(AFTER), PATCH, None, "modified").is_err());
        }
        assert_eq!(fs::read(other.0.join("file")).unwrap(), AFTER);
    }

    #[test]
    fn one_of_two_identical_hunks_reverts_at_its_own_position() {
        let repo = Repo::new();
        let file = b"a\nx\nb\nc\na\nx\nb\n";
        let patch = "@@ -1,3 +1,3 @@\n a\n-y\n+x\n b\n@@ -5,3 +5,3 @@\n a\n-y\n+x\n b\n";
        repo.write("file", file);
        reverse(&repo.0, "file", Some(file), patch, Some(1), "modified").unwrap();
        assert_eq!(fs::read(repo.0.join("file")).unwrap(), b"a\nx\nb\nc\na\ny\nb\n");
    }

    #[test]
    fn creates_and_deletes_reverse_without_losing_the_final_newline_state() {
        let repo = Repo::new();
        let add = "--- a/new\n+++ b/new\n@@ -0,0 +1,1 @@\n+new\n\\ No newline at end of file\n";
        repo.write("new", b"new");
        reverse(&repo.0, "new", Some(b"new"), add, None, "created").unwrap();
        assert!(!repo.0.join("new").exists());
        reverse(
            &repo.0,
            "new",
            None,
            &add.replace("-0,0 +1,1", "-1,1 +0,0").replace("+new", "-new"),
            None,
            "deleted",
        )
        .unwrap();
        assert_eq!(fs::read(repo.0.join("new")).unwrap(), b"new");
    }
}
