//! "Continue on this Mac" for a finished cloud result without a pull request (app/src/model/continueHere.ts; the Vixentio
//! repository's docs/platform/continue-with-another-agent.md § 7). The server decides who may take a request's kept
//! change and answers its files with the commit they start from. Rust takes them, checks each one against that commit in
//! the person's own repository, makes the git patch itself and keeps it in the archive folder, private, until New request
//! is sent or left. The files and the patch never reach the window: it gets their numbers and an id.
//!
//! The person's files, HEAD and index are only read. Git gets the start commit from origin when it's missing (as the Git
//! panel's Fetch), and while a lane's copy is made it has one ref of ours at that commit: the engine starts a copy only
//! from a ref (`baseRefV1`).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::AppState;
use crate::failure::Failure;
use crate::workspaces::{run_git, save_private, sha256, Scratch, Workspaces, MAX_PATCH};
use crate::{backend, base_diff, files, git_panel, start_point};

/// What the server sends at most: it opens 8 MB of a sealed change, and says each file in base64 again.
const MAX_CONTENT: usize = 12 * 1024 * 1024;
/// The most files a kept change has (`CheckpointPackage`).
const MAX_FILES: usize = 400;
/// Left behind by a crash or a start that never worked.
const KEPT: Duration = Duration::from_secs(24 * 60 * 60);
const FETCH: Duration = Duration::from_secs(120);

fn unreadable() -> Failure {
    Failure::new(
        "changeUnreadable",
        "Vixentio’s answer about this result wasn’t readable. Nothing was copied.",
    )
}

fn unmade() -> Failure {
    Failure::new(
        "changeDoesNotFit",
        "This result’s change doesn’t fit the commit it names in this project’s folder. Nothing was copied.",
    )
}

fn gone() -> Failure {
    Failure::new(
        "changeGone",
        "The cloud result’s copy isn’t on this computer any more. Continue it again from the cloud request.",
    )
}

fn no_base() -> Failure {
    Failure::new(
        "baseMissing",
        "Couldn’t get the commit this result starts from. Fetch in this project’s folder, then try again.",
    )
}

/// What the server answers for a change, before anything in it is believed. No `Debug`: it holds code.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Answer {
    work: Uuid,
    run: Uuid,
    files: u32,
    left_out: u32,
    flagged: u32,
    content: String,
    digest: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Content {
    version: u32,
    base: String,
    files: Vec<File>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    path: String,
    change: Kind,
    /// The git object id of the file at `base`.
    before: Option<String>,
    /// Its new content, in base64.
    after: Option<String>,
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Created,
    Modified,
    Deleted,
}

/// A change whose digest, commit and paths hold. Its files still have to match the commit (`patch`).
struct Change {
    base: String,
    files: Vec<Checked>,
}

struct Checked {
    path: String,
    kind: Kind,
    before: Option<String>,
    after: Option<Vec<u8>>,
}

/// A full commit or object id, as git writes it.
fn oid(text: &str) -> bool {
    matches!(text.len(), 40 | 64) && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn checked(content: &str, digest: &str) -> Result<Change, Failure> {
    if content.len() > MAX_CONTENT || sha256(content.as_bytes()) != digest {
        return Err(unreadable());
    }
    let content: Content = serde_json::from_str(content).map_err(|_| unreadable())?;
    if content.version != 1 || !oid(&content.base) || content.files.is_empty() || content.files.len() > MAX_FILES {
        return Err(unreadable());
    }
    let mut seen = HashSet::new();
    let mut files = Vec::with_capacity(content.files.len());
    for file in content.files {
        let sides = match file.change {
            Kind::Created => file.before.is_none() && file.after.is_some(),
            Kind::Modified => file.before.is_some() && file.after.is_some(),
            Kind::Deleted => file.before.is_some() && file.after.is_none(),
        };
        let named = file.before.as_deref().is_none_or(|id| oid(id) && id.len() == content.base.len());
        // `files::valid`: relative, no `..`, nothing in `.git`, no name that reads as another one.
        if !sides || !named || !files::valid(&file.path) || !seen.insert(file.path.clone()) {
            return Err(unreadable());
        }
        let after = file.after.map(|text| STANDARD.decode(text)).transpose().map_err(|_| unreadable())?;
        files.push(Checked {
            path: file.path,
            kind: file.change,
            before: file.before,
            after,
        });
    }
    Ok(Change { base: content.base, files })
}

async fn has_commit(root: &Path, base: &str) -> bool {
    base_diff::run(base_diff::git(root), &["cat-file", "-e", &format!("{base}^{{commit}}")], 0)
        .await
        .is_ok()
}

/// The start commit in the person's repository, fetched from origin by its id when it isn't there. No ref moves.
async fn ensure_base(root: &Path, base: &str) -> Result<(), Failure> {
    if has_commit(root, base).await {
        return Ok(());
    }
    let url = start_point::origin(root).await?;
    fetch(root, &url, base).await?;
    if has_commit(root, base).await {
        Ok(())
    } else {
        Err(no_base())
    }
}

async fn fetch(root: &Path, url: &str, base: &str) -> Result<(), Failure> {
    let mut cmd = ours(root);
    cmd.args([
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        "--no-write-fetch-head",
        "--no-auto-gc",
        "--",
        url,
        base,
    ]);
    git_panel::said(cmd, FETCH, |_| no_base()).await
}

/// Git in the person's repository, for the two things written there: fetched objects and our short-lived ref.
fn ours(root: &Path) -> Command {
    let mut cmd = git_panel::writer(root);
    let none = if cfg!(windows) { "NUL" } else { "/dev/null" };
    cmd.args(["-c", &format!("core.hooksPath={none}"), "-c", "core.logAllRefUpdates=false"]);
    cmd
}

/// The change as a git patch against its commit. Each file is matched to that commit first, so a change made for another
/// repository, or a file that isn't the one it was made from, is refused. Only plain files: a link or a submodule there
/// is refused, and git's own index refuses a path under one. Modes are the commit's; a new file is a plain one.
async fn patch(root: &Path, change: &Change) -> Result<Vec<u8>, Failure> {
    let objects = run_git(base_diff::git(root), &["rev-parse", "--git-path", "objects"], 8 * 1024)
        .await
        .map_err(|_| unmade())?;
    let objects = root.join(std::str::from_utf8(&objects).map_err(|_| unmade())?.trim_end_matches(['\n', '\r']));
    let scratch = Scratch::new(&change.base)?;
    let git = || {
        let mut cmd = scratch.git(root);
        cmd.env("GIT_ALTERNATE_OBJECT_DIRECTORIES", &objects)
            .args(["-c", "core.protectHFS=true", "-c", "core.protectNTFS=true"]);
        cmd
    };
    let mut args = vec!["ls-tree", "-z", "--full-tree", &change.base, "--"];
    args.extend(change.files.iter().map(|file| file.path.as_str()));
    let listed = run_git(git(), &args, 4 * 1024 * 1024).await.map_err(|_| unmade())?;
    let listed = std::str::from_utf8(&listed).map_err(|_| unmade())?;
    let at_base: std::collections::HashMap<&str, (&str, &str)> = listed
        .split_terminator('\0')
        .filter_map(|entry| {
            let (facts, path) = entry.split_once('\t')?;
            let mut facts = facts.split(' ');
            let (mode, _, id) = (facts.next()?, facts.next()?, facts.next()?);
            Some((path, (mode, id)))
        })
        .collect();
    let folder = scratch.path().join("new");
    std::fs::create_dir(&folder).map_err(|_| unmade())?;
    let (mut removed, mut added, mut sources) = (Vec::new(), Vec::new(), Vec::new());
    for (index, Checked { path, kind, before, after }) in change.files.iter().enumerate() {
        let mode = match (kind, at_base.get(path.as_str())) {
            (Kind::Created, None) => "100644",
            (Kind::Modified | Kind::Deleted, Some(&(mode @ ("100644" | "100755"), id))) if before.as_deref() == Some(id) => mode,
            _ => return Err(unmade()),
        };
        let Some(after) = after else {
            removed.push(path.as_str());
            continue;
        };
        let source = folder.join(index.to_string());
        std::fs::write(&source, after).map_err(|_| unmade())?;
        sources.push(source.to_str().ok_or_else(unmade)?.to_owned());
        added.push((mode, path.as_str()));
    }
    run_git(git(), &["read-tree", &change.base], 0).await.map_err(|_| unmade())?;
    if !removed.is_empty() {
        let mut args = vec!["update-index", "--force-remove", "--"];
        args.extend(removed);
        run_git(git(), &args, 0).await.map_err(|_| unmade())?;
    }
    if !added.is_empty() {
        let mut args = vec!["hash-object", "-w", "--no-filters", "--"];
        args.extend(sources.iter().map(String::as_str));
        let ids = run_git(git(), &args, 64 * 1024).await.map_err(|_| unmade())?;
        let ids: Vec<&str> = std::str::from_utf8(&ids).map_err(|_| unmade())?.lines().collect();
        if ids.len() != added.len() {
            return Err(unmade());
        }
        let entries: Vec<String> = added
            .iter()
            .zip(ids)
            .map(|((mode, path), id)| format!("{mode},{id},{path}"))
            .collect();
        let mut args = vec!["update-index", "--add"];
        for entry in &entries {
            args.extend(["--cacheinfo", entry]);
        }
        run_git(git(), &args, 0).await.map_err(|_| unmade())?;
    }
    let patch = run_git(
        git(),
        &[
            "diff",
            "--cached",
            "--binary",
            "--full-index",
            "--no-renames",
            "--no-color",
            "--no-textconv",
            "--no-ext-diff",
            &change.base,
        ],
        MAX_PATCH,
    )
    .await
    .map_err(|_| unmade())?;
    if patch.is_empty() {
        return Err(unmade());
    }
    Ok(patch)
}

/// Taken changes wait beside the archive's own patches, two files each: the patch, and where it starts.
fn folder(archive: &Path) -> PathBuf {
    archive.join("Taken")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    project: Uuid,
    base: String,
}

fn keep(archive: &Path, id: Uuid, project: Uuid, base: &str, patch: &[u8]) -> Result<(), Failure> {
    let folder = folder(archive);
    // The archive folder first, so it gets the private permissions too.
    save_private(&folder.join(format!("{id}.patch")), patch)?;
    let start = json!({ "project": project, "base": base }).to_string();
    save_private(&folder.join(format!("{id}.json")), start.as_bytes()).inspect_err(|_| forget(archive, id))
}

fn forget(archive: &Path, id: Uuid) {
    for kind in ["patch", "json"] {
        let _ = std::fs::remove_file(folder(archive).join(format!("{id}.{kind}")));
    }
}

/// At launch: what a crash or a start that never worked left behind.
pub(crate) fn sweep(archive: &Path, now: SystemTime) {
    for entry in std::fs::read_dir(folder(archive)).into_iter().flatten().flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|at| now.duration_since(at).is_ok_and(|age| age > KEPT));
        if old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn read_file(path: &Path, limit: usize) -> Option<Vec<u8>> {
    let facts = std::fs::symlink_metadata(path).ok()?;
    (facts.is_file() && facts.len() <= limit as u64)
        .then(|| std::fs::read(path).ok())
        .flatten()
}

/// A start with a taken change: what goes to the engine, and what goes away once it answered.
pub(crate) struct Starting {
    id: Uuid,
    archive: PathBuf,
    root: PathBuf,
    reference: String,
    base: String,
    /// The lane's own patch file, where the engine takes it from.
    pub(crate) patch: PathBuf,
}

impl Starting {
    /// `baseRef`, as the engine reads it: our ref, at exactly the change's commit.
    pub(crate) fn base_ref(&self) -> Value {
        let branch = self.reference.trim_start_matches("refs/remotes/vix-code/");
        json!({ "ref": self.reference, "branch": branch, "oid": self.base, "fetch": false })
    }

    /// The lane has its copy with the change in it: the kept one isn't needed any more.
    pub(crate) fn used(&self) {
        forget(&self.archive, self.id);
    }
}

impl Drop for Starting {
    // However the start ends: the lane's patch and our ref go. The ref only if it's still the one we made.
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.patch);
        let _ = ours(&self.root)
            .args(["update-ref", "-d", &self.reference, &self.base])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

/// Puts a taken change where the engine takes a lane's saved changes (`restorePatchV1`), and its commit under a ref.
pub(crate) async fn ready(workspaces: &Workspaces, project: Uuid, root: &Path, id: Uuid, lane: Uuid) -> Result<Starting, Failure> {
    let archive = workspaces.archive();
    let bytes = read_file(&folder(archive).join(format!("{id}.patch")), MAX_PATCH).ok_or_else(gone)?;
    let start = read_file(&folder(archive).join(format!("{id}.json")), 1024).ok_or_else(gone)?;
    let start: Start = serde_json::from_slice(&start).map_err(|_| gone())?;
    if start.project != project || !oid(&start.base) {
        return Err(gone());
    }
    // A lane that has saved changes of its own keeps them.
    if workspaces.saved_patch(lane).is_some() {
        return Err(Failure::invalid("This agent has saved changes already."));
    }
    ensure_base(root, &start.base).await?;
    let short = id.simple().to_string();
    let starting = Starting {
        id,
        archive: archive.to_path_buf(),
        root: root.to_path_buf(),
        reference: format!("refs/remotes/vix-code/cloud-result-{}", &short[..8]),
        base: start.base,
        patch: workspaces.patch_path(lane),
    };
    save_private(&starting.patch, &bytes)?;
    base_diff::run(ours(root), &["update-ref", &starting.reference, &starting.base], 0)
        .await
        .map_err(|_| no_base())?;
    Ok(starting)
}

/// The server's refusals in the person's words. The rest keep the words every call has.
fn said(failure: Failure) -> Failure {
    let words = match failure.reason.as_str() {
        "change_take_unavailable" => "Continuing a cloud result here is turned off for this team right now.",
        "change_not_kept" | "change_empty" => {
            "The cloud didn’t keep this result’s change. Publish it, then continue from its pull request."
        }
        "change_moved_on" => "This request has a newer result now. Try again to get that one.",
        "change_too_large" => "This change is too large to copy here. Publish it, then continue from its pull request.",
        "change_unreadable" => "The cloud’s copy of this change couldn’t be read. Publish it, then continue from its pull request.",
        "team_role_not_allowed" => "Only editors and the team’s owner can continue this request.",
        "work_not_found" => "You can’t open this request any more.",
        _ => return failure,
    };
    Failure::new(&failure.reason, words)
}

/// Takes the kept change of a cloud result for `project`. Answers `{change, files, leftOut, flagged}`, or, while some of
/// its files look secret and the person hasn't agreed, `{held: {files, leftOut, flagged}}` with nothing taken.
#[tauri::command]
pub(crate) async fn cloud_change_take(
    state: State<'_, AppState>,
    workspaces: State<'_, std::sync::Arc<Workspaces>>,
    project: Uuid,
    work: Uuid,
    run: Uuid,
    kept: String,
    agreed: bool,
) -> Result<Value, Failure> {
    let root = start_point::project_root(&state, project).await?;
    let (backend, account) = state.account()?;
    let body = json!({ "action": "changeTake", "work": work, "run": run, "kept": kept, "agreed": agreed });
    let mut answer = backend::call_from_rust(&state.http, backend, account, body).await.map_err(said)?;
    if let Some(held) = answer.get("held").filter(|_| !agreed) {
        let count = |name: &str| held.get(name).and_then(Value::as_u64).ok_or_else(unreadable);
        return Ok(json!({ "held": { "files": count("files")?, "leftOut": count("leftOut")?, "flagged": count("flagged")? } }));
    }
    let taken: Answer = serde_json::from_value(answer["change"].take()).map_err(|_| unreadable())?;
    if taken.work != work || taken.run != run {
        return Err(unreadable());
    }
    let change = checked(&taken.content, &taken.digest)?;
    if change.files.len() != taken.files as usize {
        return Err(unreadable());
    }
    ensure_base(&root, &change.base).await?;
    let patch = patch(&root, &change).await?;
    let id = Uuid::new_v4();
    keep(workspaces.archive(), id, project, &change.base, &patch)?;
    Ok(json!({ "change": id, "files": taken.files, "leftOut": taken.left_out, "flagged": taken.flagged }))
}

/// New request was left without it.
#[tauri::command]
pub(crate) async fn cloud_change_discard(workspaces: State<'_, std::sync::Arc<Workspaces>>, change: Uuid) -> Result<(), Failure> {
    forget(workspaces.archive(), change);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Folder(PathBuf);
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn temporary() -> Folder {
        let dir = std::env::temp_dir().join(format!("vix-change-{}", Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        Folder(dunce::canonicalize(&dir).unwrap())
    }

    impl Folder {
        fn git(&self, args: &[&str]) -> String {
            let out = base_diff::git(&self.0)
                .args([
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.invalid",
                    "-c",
                    "protocol.allow=always",
                ])
                .args(args)
                .output()
                .unwrap();
            assert!(out.status.success(), "{args:?}");
            String::from_utf8(out.stdout).unwrap().trim().to_owned()
        }

        /// `keep.txt`, `run.sh` (executable), `gone.txt`, and a link, committed; then the person's own unsaved work.
        fn repository() -> Self {
            let repo = temporary();
            repo.git(&["init", "-q", "-b", "trunk"]);
            fs::create_dir(repo.0.join("src")).unwrap();
            for (path, text) in [("src/keep.txt", "a\nb\n"), ("run.sh", "echo a\n"), ("gone.txt", "old\n")] {
                fs::write(repo.0.join(path), text).unwrap();
            }
            repo.git(&["add", "."]);
            repo.git(&["update-index", "--chmod=+x", "run.sh"]);
            let link = repo.0.join("target");
            fs::write(&link, "src").unwrap();
            let id = repo.git(&["hash-object", "-w", "target"]);
            fs::remove_file(&link).unwrap();
            repo.git(&["update-index", "--add", "--cacheinfo", &format!("120000,{id},link")]);
            repo.git(&["commit", "-qm", "Base"]);
            fs::write(repo.0.join("src/keep.txt"), "the person's own unsaved work\n").unwrap();
            fs::write(repo.0.join("mine.txt"), "mine\n").unwrap();
            repo.git(&["add", "mine.txt"]);
            repo
        }

        /// Everything of the person's that must not move.
        fn state(&self) -> (String, String, String, Vec<u8>) {
            (
                self.git(&["rev-parse", "--symbolic-full-name", "HEAD"]) + &self.git(&["rev-parse", "HEAD"]),
                self.git(&["for-each-ref"]),
                self.git(&["status", "--porcelain"]),
                fs::read(self.0.join(".git/index")).unwrap(),
            )
        }

        fn blob(&self, path: &str) -> String {
            self.git(&["rev-parse", &format!("HEAD:{path}")])
        }
    }

    fn content(base: &str, files: Value) -> (String, String) {
        let text = json!({ "version": 1, "base": base, "files": files }).to_string();
        let digest = sha256(text.as_bytes());
        (text, digest)
    }

    fn read(base: &str, files: Value) -> Result<Change, Failure> {
        let (text, digest) = content(base, files);
        checked(&text, &digest)
    }

    fn created(path: &str) -> Value {
        json!([{ "path": path, "change": "created", "before": null, "after": STANDARD.encode("x\n") }])
    }

    fn whole(repo: &Folder) -> Value {
        json!([
            { "path": "src/keep.txt", "change": "modified", "before": repo.blob("src/keep.txt"), "after": STANDARD.encode("a\nB\n") },
            { "path": "run.sh", "change": "modified", "before": repo.blob("run.sh"), "after": STANDARD.encode("echo b\n") },
            { "path": "gone.txt", "change": "deleted", "before": repo.blob("gone.txt"), "after": null },
            { "path": "src/ünïcode name.bin", "change": "created", "before": null, "after": STANDARD.encode([0u8, 159, 146, 150]) },
            { "path": "empty", "change": "created", "before": null, "after": "" },
        ])
    }

    #[tokio::test]
    async fn the_patch_puts_the_whole_change_on_its_commit_and_the_persons_work_stays() {
        let repo = Folder::repository();
        let (base, before) = (repo.git(&["rev-parse", "HEAD"]), repo.state());
        let bytes = patch(&repo.0, &read(&base, whole(&repo)).unwrap()).await.unwrap();
        assert_eq!(repo.state(), before);
        assert_eq!(
            fs::read_to_string(repo.0.join("src/keep.txt")).unwrap(),
            "the person's own unsaved work\n"
        );
        // As the engine does: a clean copy at the commit, the patch on it.
        let copy = temporary();
        copy.git(&["clone", "-q", repo.0.to_str().unwrap(), "."]);
        let saved = copy.0.with_extension("patch");
        fs::write(&saved, &bytes).unwrap();
        copy.git(&["apply", "--index", saved.to_str().unwrap()]);
        fs::remove_file(&saved).unwrap();
        assert_eq!(fs::read_to_string(copy.0.join("src/keep.txt")).unwrap(), "a\nB\n");
        assert_eq!(fs::read(copy.0.join("src/ünïcode name.bin")).unwrap(), [0u8, 159, 146, 150]);
        assert_eq!(fs::read(copy.0.join("empty")).unwrap(), b"");
        assert!(!copy.0.join("gone.txt").exists());
        assert!(
            copy.git(&["ls-files", "-s", "run.sh"]).starts_with("100755 "),
            "an executable stays one"
        );
    }

    #[test]
    fn a_wrong_digest_or_a_base_that_is_no_commit_id_is_refused() {
        let base = "a".repeat(40);
        let (text, digest) = content(&base, created("a.txt"));
        assert!(checked(&text, &digest).is_ok());
        assert!(checked(&text, &"0".repeat(64)).is_err());
        assert!(checked(&text.replace("a.txt", "b.txt"), &digest).is_err());
        assert!(checked(&text, "").is_err());
        for base in [
            "main",
            "HEAD",
            "",
            "--upload-pack=x",
            &"a".repeat(39),
            &"A".repeat(40),
            &"g".repeat(40),
            "refs/heads/main",
        ] {
            assert!(read(base, created("a.txt")).is_err(), "{base}");
        }
    }

    #[test]
    fn paths_that_leave_the_repository_or_reach_git_are_refused() {
        let base = "a".repeat(40);
        for path in [
            "../a",
            "a/../../b",
            "a/..",
            "..",
            ".",
            "./a",
            "/etc/hosts",
            "",
            "a//b",
            "a/",
            ".git/config",
            ".git",
            "a/.git/hooks/pre-commit",
            ".GIT/config",
            ".git./config",
            ".git /config",
            "git~1/config",
            ".g\u{200b}it/config",
            ".git::$INDEX_ALLOCATION/x",
            "C:\\a",
            "a\\..\\b",
            "a\nb",
            "a\0b",
            "a\rdiff --git a/x b/x",
            "a\u{202e}b",
        ] {
            assert!(read(&base, created(path)).is_err(), "{path:?}");
        }
        for path in ["a", ".github/workflows/x.yml", ".gitignore", "a b/c", "-rf", "src/ünï.ts"] {
            assert!(read(&base, created(path)).is_ok(), "{path:?}");
        }
    }

    #[test]
    fn an_answer_that_does_not_hold_together_is_refused() {
        let (base, id) = ("a".repeat(40), "b".repeat(40));
        let after = STANDARD.encode("x");
        for files in [
            json!([]),
            json!([{ "path": "a", "change": "created", "before": id, "after": after }]),
            json!([{ "path": "a", "change": "created", "before": null, "after": null }]),
            json!([{ "path": "a", "change": "modified", "before": null, "after": after }]),
            json!([{ "path": "a", "change": "deleted", "before": id, "after": after }]),
            json!([{ "path": "a", "change": "deleted", "before": "HEAD", "after": null }]),
            json!([{ "path": "a", "change": "deleted", "before": "b".repeat(64), "after": null }]),
            json!([{ "path": "a", "change": "renamed", "before": id, "after": after }]),
            json!([{ "path": "a", "change": "created", "before": null, "after": "not base64!" }]),
            json!([{ "path": "a", "change": "created", "before": null, "after": after, "mode": "120000" }]),
            json!([{ "path": "a", "change": "created", "before": null, "after": after }, { "path": "a", "change": "deleted", "before": id, "after": null }]),
        ] {
            assert!(read(&base, files.clone()).is_err(), "{files}");
        }
        let many: Vec<Value> = (0..=MAX_FILES).map(|n| created(&format!("f{n}"))[0].take()).collect();
        assert!(read(&base, json!(many)).is_err());
        let huge = " ".repeat(MAX_CONTENT + 1);
        assert!(checked(&huge, &sha256(huge.as_bytes())).is_err());
        assert!(checked("{\"version\":2}", &sha256(b"{\"version\":2}")).is_err());
    }

    #[tokio::test]
    async fn a_change_that_does_not_fit_its_commit_makes_no_patch() {
        let repo = Folder::repository();
        let base = repo.git(&["rev-parse", "HEAD"]);
        let (keep, link, after) = (repo.blob("src/keep.txt"), repo.blob("link"), STANDARD.encode("x\n"));
        for (why, files) in [
            (
                "a file that isn't the commit's",
                json!([{ "path": "run.sh", "change": "modified", "before": keep, "after": after }]),
            ),
            (
                "one the commit doesn't have",
                json!([{ "path": "nowhere", "change": "deleted", "before": keep, "after": null }]),
            ),
            ("a new file that is there already", created("run.sh")),
            ("a folder", created("src")),
            (
                "a link's own content",
                json!([{ "path": "link", "change": "modified", "before": link, "after": after }]),
            ),
            (
                "a link taken away",
                json!([{ "path": "link", "change": "deleted", "before": link, "after": null }]),
            ),
            ("a file through a link", created("link/evil")),
            ("a file under a file", created("run.sh/evil")),
            ("one new file under another", json!([created("n")[0], created("n/evil")[0]])),
        ] {
            assert!(patch(&repo.0, &read(&base, files).unwrap()).await.is_err(), "{why}");
        }
        assert!(patch(&repo.0, &read(&"d".repeat(40), created("a")).unwrap()).await.is_err());
        // A tree's id is no commit.
        let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
        assert!(!has_commit(&repo.0, &tree).await);
        assert!(!has_commit(&repo.0, &keep).await);
        assert!(has_commit(&repo.0, &base).await);
    }

    #[tokio::test]
    async fn a_missing_commit_is_fetched_by_its_id_and_no_ref_moves() {
        let origin = Folder::repository();
        let here = temporary();
        here.git(&["clone", "-q", origin.0.to_str().unwrap(), "."]);
        origin.git(&["commit", "-qm", "Later"]);
        let later = origin.git(&["rev-parse", "HEAD"]);
        let before = here.state();
        assert!(!has_commit(&here.0, &later).await);
        // Without an origin Vix Code trusts, it says what to do instead.
        assert!(ensure_base(&here.0, &later).await.is_err());
        fetch(&here.0, origin.0.to_str().unwrap(), &later).await.unwrap();
        assert!(ensure_base(&here.0, &later).await.is_ok());
        assert_eq!(here.state(), before);
        assert!(!here.0.join(".git/FETCH_HEAD").exists());
        assert_eq!(
            fetch(&here.0, origin.0.to_str().unwrap(), &"e".repeat(40))
                .await
                .unwrap_err()
                .reason,
            "baseMissing"
        );
    }

    #[tokio::test]
    async fn a_start_takes_the_change_from_rusts_folder_and_leaves_nothing_behind() {
        let (repo, data) = (Folder::repository(), temporary());
        let workspaces = Workspaces::new(data.0.join("Archives").join("local"));
        let (project, id, lane) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let base = repo.git(&["rev-parse", "HEAD"]);
        let before = repo.state();
        keep(workspaces.archive(), id, project, &base, b"a patch").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let folder = folder(workspaces.archive());
            assert_eq!(fs::metadata(&folder).unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(
                fs::metadata(folder.join(format!("{id}.patch"))).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        // Another project's folder, or an id that was never taken, starts nothing.
        assert!(ready(&workspaces, Uuid::new_v4(), &repo.0, id, lane).await.is_err());
        assert!(ready(&workspaces, project, &repo.0, Uuid::new_v4(), lane).await.is_err());
        let starting = ready(&workspaces, project, &repo.0, id, lane).await.unwrap();
        assert_eq!(starting.patch, data.0.join("Archives/local").join(format!("{lane}.patch")));
        assert_eq!(fs::read(&starting.patch).unwrap(), b"a patch");
        let sent = starting.base_ref();
        assert_eq!((sent["oid"].as_str(), sent["fetch"].as_bool()), (Some(base.as_str()), Some(false)));
        assert_eq!(repo.git(&["rev-parse", sent["ref"].as_str().unwrap()]), base);
        // The start failed: the change is still there for another try.
        drop(starting);
        assert!(workspaces.saved_patch(lane).is_none());
        assert_eq!(repo.state(), before);
        let starting = ready(&workspaces, project, &repo.0, id, lane).await.unwrap();
        starting.used();
        drop(starting);
        assert_eq!(
            ready(&workspaces, project, &repo.0, id, lane).await.err().unwrap().reason,
            "changeGone"
        );
        assert_eq!(repo.state(), before);
        assert_eq!(fs::read_dir(folder(workspaces.archive())).unwrap().count(), 0);
        // A lane's own saved changes are never written over.
        keep(workspaces.archive(), id, project, &base, b"a patch").unwrap();
        save_private(&workspaces.patch_path(lane), b"its own").unwrap();
        assert!(ready(&workspaces, project, &repo.0, id, lane).await.is_err());
        assert_eq!(fs::read(workspaces.patch_path(lane)).unwrap(), b"its own");
        // Launch clears old ones, and only those.
        sweep(workspaces.archive(), SystemTime::now());
        assert_eq!(fs::read_dir(folder(workspaces.archive())).unwrap().count(), 2);
        sweep(workspaces.archive(), SystemTime::now() + KEPT + Duration::from_secs(60));
        assert_eq!(fs::read_dir(folder(workspaces.archive())).unwrap().count(), 0);
        assert!(workspaces.saved_patch(lane).is_some());
    }

    #[test]
    fn a_refusal_says_what_to_do_and_an_unknown_one_keeps_its_words() {
        for reason in ["change_not_kept", "change_empty", "change_too_large", "change_unreadable"] {
            assert!(said(Failure::new(reason, "x")).message.contains("Publish it"), "{reason}");
        }
        assert_eq!(said(Failure::new("offline", "x")).message, "x");
    }
}
