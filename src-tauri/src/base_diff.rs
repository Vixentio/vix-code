//! Compare a registered lane with its fork point. Git never fetches or writes to the lane’s index.
pub(crate) mod revert;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;
use std::{fs, io::Read};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::State;
use tokio::io::AsyncReadExt;
use uuid::Uuid;

use crate::{failure::Failure, terminal::Terminals};

// Match the sidecar's Bounds.diffFiles and Bounds.fileBytes.
const FILES: usize = 200;
const BYTES: usize = 512 * 1024;
const LIST_BYTES: usize = 16 * 1024 * 1024;

fn unavailable() -> Failure {
    Failure::new("comparisonUnavailable", "Couldn’t compare this agent’s copy with its base branch.")
}

fn no_base() -> Failure {
    Failure::new("noBase", "No main branch to compare with")
}

pub(crate) fn git(root: &Path) -> Command {
    let mut cmd = Command::new(if cfg!(windows) { "git.exe" } else { "/usr/bin/git" });
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    // Git can't read the `\\?\` form Windows gives a resolved path.
    cmd.current_dir(dunce::simplified(root))
        .env_clear()
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", null)
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ATTR_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .args([
            "--no-pager",
            "--no-optional-locks",
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
            "-c",
            "diff.autoRefreshIndex=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "protocol.allow=never",
            "-c",
            "credential.helper=",
            "-c",
            "core.bigFileThreshold=524288",
            "-c",
            "maintenance.auto=false",
        ]);
    cmd
}

// Bound output while the child is running. No stderr or repository settings reach the webview.
pub(crate) async fn run(mut cmd: Command, args: &[&str], limit: usize) -> Result<Vec<u8>, Failure> {
    cmd.stdin(Stdio::null()).stderr(Stdio::null()).args(args);
    let mut child = tokio::process::Command::from(cmd)
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| unavailable())?;
    let mut bytes = Vec::new();
    let mut out = child.stdout.take().ok_or_else(unavailable)?.take(limit as u64 + 1);
    let status = tokio::time::timeout(Duration::from_secs(30), async {
        out.read_to_end(&mut bytes).await.map_err(|_| unavailable())?;
        if bytes.len() > limit {
            return Err(unavailable());
        }
        child.wait().await.map_err(|_| unavailable())
    })
    .await
    .map_err(|_| unavailable())??;
    if !status.success() {
        return Err(unavailable());
    }
    Ok(bytes)
}

pub(crate) fn checked_copy(root: &Path) -> Result<(), Failure> {
    let git = root.join(".git");
    if dunce::canonicalize(root).ok().as_deref() != Some(root)
        || git.is_symlink()
        || ["objects", "refs"]
            .iter()
            .any(|name| !git.join(name).symlink_metadata().is_ok_and(|m| m.is_dir()))
        || [
            "config",
            "index",
            "HEAD",
            "packed-refs",
            "info",
            "info/exclude",
            "objects/info",
            "objects/pack",
            "refs/heads",
            "refs/remotes",
        ]
        .iter()
        .any(|name| git.join(name).is_symlink())
        || ["commondir", "objects/info/alternates"]
            .iter()
            .any(|name| git.join(name).symlink_metadata().is_ok())
    {
        return Err(unavailable());
    }
    Ok(())
}

async fn branch(root: &Path) -> Result<(String, String), Failure> {
    checked_copy(root)?;
    let command = || {
        let mut cmd = git(root);
        cmd.args(["--git-dir=.git", "--work-tree=."]);
        cmd
    };
    // Check Git itself separately so a missing executable or damaged repository is not reported as a missing branch.
    run(command(), &["rev-parse", "--git-dir"], 4096).await?;
    let mut choices = Vec::new();
    if let Ok(bytes) = run(command(), &["symbolic-ref", "-q", "refs/remotes/origin/HEAD"], 1024).await {
        if let Some(name) = std::str::from_utf8(&bytes)
            .ok()
            .and_then(|s| s.trim_end().strip_prefix("refs/remotes/origin/"))
        {
            choices.push((name.to_owned(), "refs/remotes/origin/HEAD".to_owned()));
        }
    }
    for name in ["main", "master"] {
        choices.push((name.into(), format!("refs/heads/{name}")));
    }
    for (name, reference) in choices {
        if run(command(), &["show-ref", "--verify", "--quiet", &reference], 0).await.is_ok() {
            return Ok((name, reference));
        }
    }
    Err(no_base())
}

// A private Git directory keeps the project's clean filters, diff drivers and core.worktree out of worktree reads.
// Git still sees the lane's index and object store. The temporary directory contains no file contents.
struct View {
    dir: PathBuf,
    private_index: bool,
}

impl Drop for View {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

impl View {
    fn new(base: &str) -> Result<Self, Failure> {
        let path = std::env::temp_dir().join(format!("vix-diff-{}", Uuid::new_v4()));
        crate::workspaces::private_folder(&path).map_err(|_| unavailable())?;
        let view = Self {
            dir: path,
            private_index: false,
        };
        fs::create_dir(view.dir.join("refs")).map_err(|_| unavailable())?;
        fs::write(view.dir.join("HEAD"), base).map_err(|_| unavailable())?;
        if base.len() == 64 {
            fs::write(
                view.dir.join("config"),
                "[core]\nrepositoryformatversion = 1\n[extensions]\nobjectformat = sha256\n",
            )
            .map_err(|_| unavailable())?;
        }
        Ok(view)
    }

    fn command(&self, root: &Path) -> Command {
        let root = dunce::simplified(root);
        let mut cmd = git(root);
        cmd.env("GIT_DIR", &self.dir)
            .env("GIT_WORK_TREE", root)
            // A copy of only some folders (lane_folders.rs): a file written where one was left out is looked at again.
            .args(["-c", "core.sparseCheckout=true"])
            .arg("-c")
            .arg(format!("core.excludesFile={}", root.join(".git/info/exclude").display()));
        if !self.private_index {
            cmd.env("GIT_INDEX_FILE", root.join(".git/index"))
                .env("GIT_OBJECT_DIRECTORY", root.join(".git/objects"));
        }
        cmd
    }

    // Intent-to-add lets Git compare untracked files too, including a staged deletion recreated on disk.
    // Both the scratch index and its empty blob live in this private directory.
    async fn include_new(&mut self, root: &Path, path: Option<&str>) -> Result<bool, Failure> {
        let mut args = vec!["ls-files", "--others", "--exclude-standard", "-z", "--"];
        args.extend(path);
        let data = run(self.command(root), &args, LIST_BYTES).await?;
        let mut extra = Vec::new();
        let mut truncated = false;
        for raw in data.split(|&b| b == 0).filter(|name| !name.is_empty()) {
            if extra.len() == FILES {
                truncated = true;
                break;
            }
            match std::str::from_utf8(raw) {
                Ok(file) if allowed(file) && regular(root, file).is_ok() => extra.push(file),
                _ => truncated = true,
            }
        }
        if extra.is_empty() {
            return Ok(truncated);
        }
        let index = root.join(".git/index");
        if index.exists() {
            let meta = index.symlink_metadata().map_err(|_| unavailable())?;
            if !meta.is_file() || meta.len() > 64 * 1024 * 1024 {
                return Err(unavailable());
            }
            fs::copy(index, self.dir.join("index")).map_err(|_| unavailable())?;
        }
        let objects = dunce::simplified(root).join(".git/objects");
        let objects = objects.to_str().filter(|s| !s.contains(['\n', '\r'])).ok_or_else(unavailable)?;
        fs::create_dir_all(self.dir.join("objects/info")).map_err(|_| unavailable())?;
        fs::write(self.dir.join("objects/info/alternates"), objects).map_err(|_| unavailable())?;
        self.private_index = true;
        for group in extra.chunks(24) {
            let mut args = vec!["add", "--intent-to-add", "--force", "--"];
            args.extend_from_slice(group);
            run(self.command(root), &args, 0).await?;
        }
        Ok(truncated)
    }
}

pub(crate) fn allowed(path: &str) -> bool {
    if path.len() > 1024 || path.contains(['\\', ':', '\0']) {
        return false;
    }
    let lower = path.to_ascii_lowercase();
    // Keep secrets out of the comparison as the sidecar does for checkpoints.
    let name = lower.rsplit('/').next().unwrap_or_default();
    let config = format!("/{lower}/");
    if ["/.config/gh/", "/.config/gcloud/", "/.config/git/", "/.config/hub/", "/.config/op/"]
        .iter()
        .any(|part| config.contains(part))
    {
        return false;
    }
    !lower.split('/').any(|part| {
        matches!(
            part,
            "" | "." | ".." | ".git" | ".ssh" | ".aws" | ".gnupg" | ".azure" | ".kube" | ".docker"
        )
    }) && !name.starts_with(".env")
        && !["credentials", "secrets", "service-account", "service_account"].iter().any(|p| {
            name.strip_prefix(p)
                .is_some_and(|suffix| suffix.is_empty() || suffix.starts_with(['.', '-', '_']))
        })
        && !name
            .strip_prefix("id_")
            .is_some_and(|suffix| !suffix.contains('.') || suffix.ends_with(".pub"))
        && !matches!(
            name,
            ".npmrc" | ".netrc" | ".pypirc" | ".pgpass" | ".yarnrc" | ".yarnrc.yml" | ".git-credentials" | ".htpasswd" | ".dockercfg"
        )
        && !matches!(
            name.rsplit_once('.').map(|(_, ext)| ext),
            Some(
                "pem"
                    | "key"
                    | "p12"
                    | "pfx"
                    | "keystore"
                    | "jks"
                    | "mobileprovision"
                    | "cer"
                    | "der"
                    | "p8"
                    | "tfstate"
                    | "kdbx"
                    | "ppk"
                    | "asc"
                    | "gpg"
            )
        )
        && !name.ends_with(".tfstate.backup")
}

pub(crate) fn regular(root: &Path, path: &str) -> Result<fs::Metadata, Failure> {
    let file = root.join(path);
    let meta = file.symlink_metadata().map_err(|_| unavailable())?;
    if !meta.is_file() || dunce::canonicalize(&file).map_err(|_| unavailable())? != file {
        return Err(unavailable());
    }
    #[cfg(unix)]
    if std::os::unix::fs::MetadataExt::nlink(&meta) != 1 {
        return Err(unavailable());
    }
    Ok(meta)
}

fn contents(root: &Path, path: &str) -> Result<Vec<u8>, Failure> {
    read_bounded(root, path, BYTES)
}

pub(crate) fn read_bounded(root: &Path, path: &str, limit: usize) -> Result<Vec<u8>, Failure> {
    let meta = regular(root, path)?;
    if meta.len() > limit as u64 {
        return Err(Failure::new("tooLarge", "Too large to show here."));
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "macos")]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK);
    #[cfg(all(unix, not(target_os = "macos")))]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NOFOLLOW | libc::O_NONBLOCK);
    let mut bytes = Vec::new();
    options
        .open(root.join(path))
        .and_then(|file| file.take(limit as u64 + 1).read_to_end(&mut bytes))
        .map_err(|_| unavailable())?;
    Ok(bytes)
}

fn binary(bytes: &[u8]) -> bool {
    bytes.contains(&0) || std::str::from_utf8(bytes).is_err()
}

fn omitted(path: &str, reason: &str) -> Value {
    json!({"path": path, "reason": reason, "added": 0, "removed": 0})
}

async fn patch(view: &View, root: &Path, path: &str, change: &str) -> Result<Value, Failure> {
    if change != "deleted" {
        let bytes = match contents(root, path) {
            Ok(bytes) if bytes.len() <= BYTES => bytes,
            Err(error) if error.reason != "tooLarge" => return Err(error),
            _ => return Ok(omitted(path, "tooLarge")),
        };
        if binary(&bytes) {
            return Ok(omitted(path, "binary"));
        }
    }
    if change != "created" {
        let blob = format!("HEAD:{path}");
        let size = run(view.command(root), &["cat-file", "-s", &blob], 32).await?;
        if String::from_utf8_lossy(&size).trim().parse::<usize>().map_err(|_| unavailable())? > BYTES {
            return Ok(omitted(path, "tooLarge"));
        }
        if binary(&run(view.command(root), &["cat-file", "blob", &blob], BYTES).await?) {
            return Ok(omitted(path, "binary"));
        }
    }
    let bytes = run(
        view.command(root),
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-color",
            "--ignore-submodules=all",
            "HEAD",
            "--",
            path,
        ],
        5 * BYTES,
    )
    .await?;
    if binary(&bytes) || bytes.split(|&b| b == b'\n').any(|line| line.starts_with(b"Binary files ")) {
        return Ok(omitted(path, "binary"));
    }
    Ok(json!({"path":path,"diff":String::from_utf8_lossy(&bytes)}))
}

#[derive(Serialize)]
struct FileChange<'a> {
    path: &'a str,
    change: &'static str,
    added: Option<usize>,
    removed: Option<usize>,
}

/// The base branch's name and the commit the lane's copy left it at.
async fn fork_point(root: &Path) -> Result<(String, String), Failure> {
    let (name, reference) = branch(root).await?;
    let bytes = run(
        git(root),
        &["--git-dir=.git", "--work-tree=.", "merge-base", &reference, "HEAD"],
        80,
    )
    .await
    .map_err(|_| no_base())?;
    let base = std::str::from_utf8(&bytes).map_err(|_| unavailable())?.trim();
    if !matches!(base.len(), 40 | 64) || !base.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(unavailable());
    }
    Ok((name, base.to_owned()))
}

/// The largest picture or PDF shown beside its earlier self, each side.
const SIDE_BYTES: usize = 8 * 1024 * 1024;
/// The largest video, each side.
const VIDEO_BYTES: usize = 32 * 1024 * 1024;

/// How a file that isn't text is drawn, and the most of it that's read: by its extension, and only when its bytes are
/// that (`side_matches`).
fn side_type(path: &str) -> Option<(String, &'static str, usize)> {
    let ext = path.rsplit_once('.')?.1.to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        _ => return None,
    };
    let limit = if mime.starts_with("video/") { VIDEO_BYTES } else { SIDE_BYTES };
    Some((ext, mime, limit))
}

/// The bytes are what the name says: a video's container, or a picture's or PDF's signature.
fn side_matches(ext: &str, bytes: &[u8]) -> bool {
    match ext {
        "mp4" | "mov" => bytes.get(4..8) == Some(b"ftyp"),
        "webm" => bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]),
        _ => crate::attachments::content_matches(ext, bytes),
    }
}

/// One side: its size, and its bytes when they're a picture or video that can be shown (else why not).
fn side(ext: &str, size: usize, bytes: Option<Vec<u8>>) -> Value {
    match bytes {
        None => json!({ "size": size, "reason": "tooLarge" }),
        Some(bytes) if !side_matches(ext, &bytes) => json!({ "size": size, "reason": "binary" }),
        Some(bytes) => json!({ "size": size, "data": STANDARD.encode(bytes) }),
    }
}

/// A picture, PDF or video of the change, before (where the copy left its base branch) and now (in the copy). A side that
/// isn't there is null: a new file has no before, a deleted one no now, and without a base branch there's no before.
async fn sides(root: &Path, path: &str) -> Result<Value, Failure> {
    let refused = || Failure::invalid("That isn’t a file of the change.");
    if !allowed(path) {
        return Err(refused());
    }
    let (ext, mime, limit) = side_type(path).ok_or_else(refused)?;
    checked_copy(root)?;
    let now = match root.join(path).symlink_metadata() {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Value::Null,
        _ => {
            let size = regular(root, path)?.len() as usize;
            match read_bounded(root, path, limit) {
                Err(error) if error.reason == "tooLarge" => side(&ext, size, None),
                read => side(&ext, size, Some(read?).filter(|bytes| bytes.len() <= limit)),
            }
        }
    };
    let (base, before) = match fork_point(root).await {
        Err(error) if error.reason == "noBase" => (None, Value::Null),
        Err(error) => return Err(error),
        Ok((name, commit)) => {
            let blob = format!("{commit}:{path}");
            let command = || {
                let mut cmd = git(root);
                cmd.args(["--git-dir=.git", "--work-tree=."]);
                cmd
            };
            let before = match run(command(), &["cat-file", "-t", &blob], 32).await {
                Ok(kind) if kind.trim_ascii() == b"blob" => {
                    let size = run(command(), &["cat-file", "-s", &blob], 32).await?;
                    let size = String::from_utf8_lossy(&size).trim().parse::<usize>().map_err(|_| unavailable())?;
                    let bytes = if size > limit {
                        None
                    } else {
                        Some(run(command(), &["cat-file", "blob", &blob], limit).await?)
                    };
                    side(&ext, size, bytes)
                }
                _ => Value::Null,
            };
            (Some(name), before)
        }
    };
    Ok(json!({ "type": mime, "base": base, "before": before, "now": now }))
}

pub(crate) async fn compare(root: &Path, path: Option<&str>) -> Result<Value, Failure> {
    if path.is_some_and(|p| !allowed(p)) {
        return Err(Failure::invalid("That isn’t a file of the change."));
    }
    let (name, base) = fork_point(root).await?;
    let mut view = View::new(&base)?;
    let mut tracked = vec![
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--ignore-submodules=all",
        "--raw",
        "-z",
        "HEAD",
        "--",
    ];
    tracked.extend(path);
    let mut truncated = view.include_new(root, path).await?;
    let raw = run(view.command(root), &tracked, LIST_BYTES).await?;
    let mut rows = BTreeMap::new();
    // With rename detection off, each raw record has one path. Check it before requesting any line counts.
    let mut records = raw.split(|&b| b == 0);
    while let Some(record) = records.next() {
        if record.is_empty() {
            break;
        }
        let raw_path = records.next().ok_or_else(unavailable)?;
        let Ok(file) = std::str::from_utf8(raw_path) else {
            truncated = true;
            continue;
        };
        let change = match record.last() {
            Some(b'A') => "created",
            Some(b'D') => "deleted",
            _ => "modified",
        };
        if !allowed(file) || (change != "deleted" && regular(root, file).is_err()) {
            truncated = true;
            continue;
        }
        if rows.len() == FILES {
            truncated = true;
            break;
        }
        rows.insert(
            file,
            FileChange {
                path: file,
                change,
                added: None,
                removed: None,
            },
        );
    }
    let names: Vec<_> = rows.keys().copied().collect();
    for group in names.chunks(24) {
        let mut args = vec![
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--ignore-submodules=all",
            "--numstat",
            "-z",
            "HEAD",
            "--",
        ];
        args.extend_from_slice(group);
        let counts = run(view.command(root), &args, LIST_BYTES).await?;
        for line in counts.split(|&b| b == 0) {
            let Ok(row) = std::str::from_utf8(line) else { continue };
            let mut fields = row.splitn(3, '\t');
            if let (Some(a), Some(d), Some(file)) = (fields.next(), fields.next(), fields.next()) {
                if let Some(entry) = rows.get_mut(file) {
                    entry.added = a.parse().ok();
                    entry.removed = d.parse().ok();
                }
            }
        }
    }
    if let Some(path) = path {
        let file = rows.get(path).ok_or_else(unavailable)?;
        let mut result = patch(&view, root, path, file.change).await?;
        if result.get("diff").is_some() {
            result["added"] = json!(file.added);
            result["removed"] = json!(file.removed);
        }
        return Ok(result);
    }
    Ok(json!({"base": name, "files": rows.into_values().collect::<Vec<_>>(), "truncated": truncated}))
}

/// How much of the comparison's diffs an AI review takes, as JSON text (`aiReviewV1`): what the engine accepts in all
/// (768 KB) and what one line to it may carry (1 MiB), with room for the rest of the request.
const REVIEW_JSON: usize = 600 * 1024;

/// The copy's change against its base branch for an AI review (`aiReviewV1`), from the same comparison the diff view
/// shows: every listed file, each with its diff until the budget is spent (the rest go by name, for the agent to read).
/// Files whose diff isn't text, or is too large, go by name too.
pub(crate) async fn review_changes(root: &Path) -> Result<Value, Failure> {
    let listed = compare(root, None).await?;
    let mut budget = REVIEW_JSON;
    let mut changes = Vec::new();
    for file in listed["files"].as_array().into_iter().flatten() {
        let (Some(path), Some(change)) = (file["path"].as_str(), file["change"].as_str()) else {
            continue;
        };
        let mut entry = json!({ "path": path, "change": change });
        if budget > 0 {
            // A file that can't be read now goes by name, as one that isn't text does.
            let patch = compare(root, Some(path)).await.unwrap_or_default();
            if let Some(diff) = patch["diff"].as_str() {
                let size = serde_json::to_string(diff).map_or(usize::MAX, |text| text.len());
                if diff.len() <= BYTES && size <= budget {
                    budget -= size;
                    entry["diff"] = json!(diff);
                }
            }
        }
        changes.push(entry);
    }
    Ok(Value::Array(changes))
}

#[tauri::command]
pub async fn thread_base_branch(terminals: State<'_, Arc<Terminals>>, thread: Uuid) -> Result<String, Failure> {
    let root = terminals.lane_copy(thread).ok_or_else(unavailable)?;
    Ok(branch(&root).await?.0)
}

#[tauri::command]
pub async fn thread_base_diff(terminals: State<'_, Arc<Terminals>>, thread: Uuid, path: Option<String>) -> Result<Value, Failure> {
    let root = terminals.lane_copy(thread).ok_or_else(unavailable)?;
    compare(&root, path.as_deref()).await
}

/// A picture, PDF or video of a lane's change, before and now, for the diff.
#[tauri::command]
pub async fn thread_file_sides(terminals: State<'_, Arc<Terminals>>, thread: Uuid, path: String) -> Result<Value, Failure> {
    let root = terminals.lane_copy(thread).ok_or_else(unavailable)?;
    sides(&root, &path).await
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) struct Repo(pub(crate) PathBuf);

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    impl Repo {
        pub(crate) fn new() -> Self {
            let path = std::env::temp_dir().join(format!("base-diff-{}", Uuid::new_v4()));
            fs::create_dir(&path).unwrap();
            let repo = Self(dunce::canonicalize(&path).unwrap());
            repo.git(&["init", "-q", "-b", "topic"]);
            repo.write("file", b"start\n");
            repo.write("removed", b"remove me\n");
            repo.git(&["add", "."]);
            repo.git(&["commit", "-qm", "Start"]);
            repo
        }

        pub(crate) fn git(&self, args: &[&str]) {
            assert!(
                git(&self.0)
                    .args([
                        "-c",
                        "user.name=Test",
                        "-c",
                        "user.email=test@example.invalid",
                        "-c",
                        "commit.gpgsign=false"
                    ])
                    .args(args)
                    .status()
                    .unwrap()
                    .success(),
                "{args:?}"
            );
        }

        pub(crate) fn write(&self, path: &str, bytes: &[u8]) {
            fs::write(self.0.join(path), bytes).unwrap();
        }

        async fn diff(&self, path: Option<&str>) -> Value {
            compare(&self.0, path).await.unwrap()
        }
    }

    #[tokio::test]
    async fn a_picture_is_read_before_and_now_and_only_when_its_bytes_are_one() {
        let png = |tail: &[u8]| [b"\x89PNG\r\n\x1a\n", tail].concat();
        let repo = Repo::new();
        for name in ["logo.png", "old.png"] {
            repo.write(name, &png(b"before"));
        }
        repo.write("paper.pdf", b"%PDF-1.4 before");
        repo.git(&["add", "."]);
        repo.git(&["commit", "-qm", "Pictures"]);
        repo.git(&["branch", "main"]);
        repo.write("logo.png", &png(b"committed"));
        repo.git(&["commit", "-qam", "Change"]);
        repo.write("logo.png", &png(b"now"));
        repo.write("new.png", &png(b"new"));
        repo.write("fake.png", b"<svg onload=alert(1)>");
        fs::remove_file(repo.0.join("old.png")).unwrap();
        let data = |bytes: &[u8]| json!({ "size": bytes.len(), "data": STANDARD.encode(bytes) });
        let read = |path: &'static str| sides(&repo.0, path);

        assert_eq!(
            read("logo.png").await.unwrap(),
            json!({ "type": "image/png", "base": "main", "before": data(&png(b"before")), "now": data(&png(b"now")) })
        );
        let new = read("new.png").await.unwrap();
        assert_eq!((&new["before"], &new["now"]), (&Value::Null, &data(&png(b"new"))));
        let old = read("old.png").await.unwrap();
        assert_eq!((&old["before"], &old["now"]), (&data(&png(b"before")), &Value::Null));
        assert_eq!(read("paper.pdf").await.unwrap()["type"], "application/pdf");
        assert_eq!(read("fake.png").await.unwrap()["now"], json!({ "size": 21, "reason": "binary" }));

        // Too large says so, with its size and without its bytes.
        repo.write("new.png", &png(&vec![0; SIDE_BYTES]));
        assert_eq!(
            read("new.png").await.unwrap()["now"],
            json!({ "size": SIDE_BYTES + 8, "reason": "tooLarge" })
        );

        // Nothing but pictures and PDFs of the copy itself.
        for path in ["file", "../logo.png", "/etc/x.png", ".git/x.png", ".ssh/x.png", "a:b.png", ""] {
            assert!(sides(&repo.0, path).await.is_err(), "{path}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(repo.0.join("logo.png"), repo.0.join("link.png")).unwrap();
            assert!(read("link.png").await.is_err());
        }
        // No base branch: what's there now, alone.
        repo.git(&["branch", "-D", "main"]);
        let alone = read("logo.png").await.unwrap();
        assert_eq!((&alone["base"], &alone["before"]), (&Value::Null, &Value::Null));
        assert_eq!(alone["now"], data(&png(b"now")));
    }

    #[tokio::test]
    async fn a_video_is_read_before_and_now_with_its_own_bound() {
        let mp4 = |tail: &[u8]| [b"\0\0\0\x20ftypisom", tail].concat();
        let repo = Repo::new();
        repo.write("demo.mp4", &mp4(b"before"));
        repo.git(&["add", "."]);
        repo.git(&["commit", "-qm", "Video"]);
        repo.git(&["branch", "main"]);
        repo.write("demo.mp4", &mp4(b"now"));
        repo.write("clip.webm", b"\x1A\x45\xDF\xA3 webm");
        repo.write("CLIP.MOV", b"\0\0\0\x14ftypqt  ");
        repo.write("list.mp4", b"#EXTM3U\nhttp://example.test/a.ts");
        let data = |bytes: &[u8]| json!({ "size": bytes.len(), "data": STANDARD.encode(bytes) });
        let read = |path: &'static str| sides(&repo.0, path);

        assert_eq!(
            read("demo.mp4").await.unwrap(),
            json!({ "type": "video/mp4", "base": "main", "before": data(&mp4(b"before")), "now": data(&mp4(b"now")) })
        );
        assert_eq!(read("clip.webm").await.unwrap()["type"], "video/webm");
        assert!(read("clip.webm").await.unwrap()["now"]["data"].is_string());
        assert_eq!(read("CLIP.MOV").await.unwrap()["type"], "video/quicktime");
        // A playlist, or anything else that names other files, isn't a video of its own.
        assert_eq!(read("list.mp4").await.unwrap()["now"]["reason"], "binary");

        // Larger than a picture may be, and no larger than a video may.
        repo.write("demo.mp4", &mp4(&vec![0; SIDE_BYTES]));
        assert!(read("demo.mp4").await.unwrap()["now"]["data"].is_string());
        repo.write("demo.mp4", &mp4(&vec![0; VIDEO_BYTES]));
        assert_eq!(
            read("demo.mp4").await.unwrap()["now"],
            json!({ "size": VIDEO_BYTES + 12, "reason": "tooLarge" })
        );
    }

    #[tokio::test]
    async fn a_review_takes_every_file_and_the_diffs_that_fit() {
        let repo = Repo::new();
        repo.git(&["branch", "main"]);
        repo.write("file", b"committed\n");
        repo.git(&["commit", "-qam", "Change"]);
        repo.write("new", b"fresh\n");
        repo.write("picture", &[0, 1, 2, 3]);
        let changes = review_changes(&repo.0).await.unwrap();
        let rows: Vec<_> = changes
            .as_array()
            .unwrap()
            .iter()
            .map(|row| {
                (
                    row["path"].as_str().unwrap(),
                    row["change"].as_str().unwrap(),
                    row.get("diff").is_some(),
                )
            })
            .collect();
        assert_eq!(
            rows,
            [("file", "modified", true), ("new", "created", true), ("picture", "created", false)]
        );
        assert!(changes[0]["diff"].as_str().unwrap().contains("-start\n+committed"));

        // Past the budget a file goes by name.
        let big = "x".repeat(BYTES - 1024) + "\n";
        for name in ["a", "b"] {
            repo.write(name, big.as_bytes());
        }
        let changes = review_changes(&repo.0).await.unwrap();
        let with: Vec<_> = changes
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row.get("diff").is_some())
            .map(|row| row["path"].as_str().unwrap())
            .collect();
        assert_eq!(with, ["a", "file", "new"]);
        let total: usize = changes
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|row| row["diff"].as_str())
            .map(|diff| serde_json::to_string(diff).unwrap().len())
            .sum();
        assert!(total <= REVIEW_JSON);
    }

    #[tokio::test]
    async fn compares_the_common_ancestor_with_the_entire_copy_without_staging() {
        let repo = Repo::new();
        repo.git(&["branch", "main"]);
        repo.write("file", b"committed\n");
        repo.git(&["commit", "-qam", "Change"]);
        repo.write("file", b"committed\nworking\n");
        repo.write("staged", b"staged\n");
        repo.git(&["add", "staged"]);
        fs::remove_file(repo.0.join("removed")).unwrap();
        repo.write("-new [x]", b"untracked\nlast");
        repo.write(".git/info/exclude", b"ignored\n");
        repo.write("ignored", b"ignored\n");
        let index = fs::read(repo.0.join(".git/index")).unwrap();
        let list = repo.diff(None).await;
        assert_eq!(list["base"], "main");
        assert_eq!(list["truncated"], false);
        assert_eq!(list["files"].as_array().unwrap().len(), 4);
        assert_eq!(list["files"][0]["added"], 2);
        assert_eq!(list["files"][1]["removed"], 1);
        assert_eq!(list["files"][2]["change"], "deleted");
        assert_eq!(list["files"][3]["change"], "created");
        assert!(repo.diff(Some("file")).await["diff"]
            .as_str()
            .unwrap()
            .contains("-start\n+committed\n+working"));
        assert!(repo.diff(Some("-new [x]")).await["diff"]
            .as_str()
            .unwrap()
            .contains("+untracked\n+last"));
        assert!(repo.diff(Some("removed")).await["diff"].as_str().unwrap().contains("-remove me"));
        assert_eq!(index, fs::read(repo.0.join(".git/index")).unwrap());
        for path in ["ignored", "../file", ".git/config", "/etc/passwd", "*", "secrets.json"] {
            assert!(compare(&repo.0, Some(path)).await.is_err(), "{path}");
        }
    }

    #[tokio::test]
    async fn a_recreated_file_and_diverged_main_are_compared_from_the_common_commit() {
        let repo = Repo::new();
        repo.git(&["branch", "fork"]);
        repo.write("upstream", b"on main alone");
        repo.git(&["add", "upstream"]);
        repo.git(&["commit", "-qm", "Advance main"]);
        repo.git(&["branch", "main"]);
        repo.git(&["update-ref", "refs/heads/topic", "fork"]);
        repo.git(&["read-tree", "fork"]);
        fs::remove_file(repo.0.join("upstream")).unwrap();
        repo.write("file", b"changed on topic");
        repo.git(&["commit", "-qam", "Advance topic"]);
        repo.git(&["rm", "--cached", "-q", "removed"]);
        repo.write("removed", b"back again");
        let list = repo.diff(None).await;
        assert_eq!(list["files"].as_array().unwrap().len(), 2);
        assert_eq!(list["files"][1]["change"], "modified");
        assert!(repo.diff(Some("removed")).await["diff"].as_str().unwrap().contains("+back again"));
    }

    #[tokio::test]
    async fn prefers_the_origin_default_over_main_then_master_and_reports_no_base() {
        let repo = Repo::new();
        assert_eq!(compare(&repo.0, None).await.unwrap_err().message, "No main branch to compare with");
        repo.git(&["branch", "master"]);
        assert_eq!(repo.diff(None).await["base"], "master");
        repo.git(&["branch", "main"]);
        repo.git(&["update-ref", "refs/remotes/origin/release/stable", "HEAD"]);
        repo.git(&["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/release/stable"]);
        assert_eq!(repo.diff(None).await["base"], "release/stable");
        assert_eq!(repo.diff(None).await["files"], json!([]));
    }

    #[tokio::test]
    async fn limits_the_list_and_both_sides_of_each_patch() {
        let repo = Repo::new();
        repo.write("removed", &vec![b'x'; 512 * 1024 + 1]);
        repo.git(&["commit", "-qam", "Large file"]);
        repo.git(&["branch", "main"]);
        repo.write("removed", b"small\n");
        repo.write("file", b"binary\0data");
        repo.write("large", &vec![b'x'; 512 * 1024 + 1]);
        repo.write("binary", &[0xff]);
        for (path, reason) in [
            ("file", "binary"),
            ("binary", "binary"),
            ("large", "tooLarge"),
            ("removed", "tooLarge"),
        ] {
            let answer = repo.diff(Some(path)).await;
            assert_eq!(answer["reason"], reason);
            assert!(answer.get("diff").is_none());
        }
        for i in 0..201 {
            repo.write(&format!("extra-{i}"), b"more");
        }
        let list = repo.diff(None).await;
        assert_eq!(list["truncated"], true);
        assert_eq!(list["files"].as_array().unwrap().len(), 200);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn refuses_links_outside_the_copy_and_borrowed_git_history() {
        let repo = Repo::new();
        repo.git(&["branch", "main"]);
        std::os::unix::fs::symlink(repo.0.parent().unwrap(), repo.0.join("outside")).unwrap();
        assert!(compare(&repo.0, Some("outside")).await.is_err());
        assert!(compare(&repo.0, Some("outside/file")).await.is_err());
        repo.write(".git/commondir", b"../elsewhere");
        assert!(compare(&repo.0, None).await.is_err());
    }
}
