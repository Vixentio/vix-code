//! What each lane's copy takes on this disk, and removing the ones that hold nothing of their own (gap 1.13).
//!
//! A copy may go only when deleting it loses nothing: every commit it has is in the project folder's repository or in
//! the published commit, and every file it changed is, byte for byte, in that commit (or it changed none). That is read
//! again here right before the engine removes the copy, so what the window believes decides nothing. Files git ignores
//! (build output, installed packages) go with the copy; the window says so before it asks.
//!
//! The size is what deleting the copy gives back: a copy is an APFS clone, so most of its blocks are shared with the
//! project folder and only its own ("private") ones count. Elsewhere it is what the files take.

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::State;
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::commands::AppState;
use crate::failure::Failure;
use crate::terminal::Terminals;
use crate::workspaces::{archive_when_stopped, run_git, staged_work, Workspaces};

/// Measuring reads every file's size; one copy at a time keeps the disk for the agents.
static ONE_AT_A_TIME: Semaphore = Semaphore::const_new(1);
/// A copy that takes longer than this to measure answers what was counted so far (`more`).
const MEASURE_FOR: Duration = Duration::from_secs(60);
const MAX_REFS: usize = 2_000;
/// Commits the copy has and the project folder doesn't, looked at one by one.
const MAX_OWN_COMMITS: usize = 32;
const LISTING: usize = 64 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Holds {
    /// Nothing changed in it.
    Nothing,
    /// Every change it has is in the published commit.
    Published,
    /// Changes that are nowhere else.
    Unsaved,
}

#[derive(Debug, Serialize)]
pub(crate) struct CopyDisk {
    /// What deleting the copy gives back.
    bytes: u64,
    /// Measuring stopped early: it takes at least `bytes`.
    more: bool,
    /// None when git couldn't say; the copy is then treated as holding changes.
    holds: Option<Holds>,
    /// A terminal is open in it.
    open: bool,
    /// Free space on the disk it's on.
    free: Option<u64>,
}

fn unavailable() -> Failure {
    Failure::new("copyUnavailable", "This agent's copy isn't available.")
}

/// A full commit id, as git and GitHub write one.
fn commit_id(text: &str) -> Option<&str> {
    (matches!(text.len(), 40 | 64) && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))).then_some(text)
}

// MARK: Size

/// The blocks only this file uses. None: this system can't say, so the file counts whole.
#[cfg(target_os = "macos")]
fn private_bytes(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    #[repr(C, packed(4))]
    struct Answer {
        length: u32,
        private: i64,
    }
    // <sys/attr.h>: the extended common attributes travel in `forkattr` when this option says so.
    const FSOPT_NOFOLLOW: libc::c_ulong = 0x1;
    const FSOPT_ATTR_CMN_EXTENDED: libc::c_ulong = 0x20;
    let name = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut wanted = libc::attrlist {
        bitmapcount: 5,
        reserved: 0,
        commonattr: 0,
        volattr: 0,
        dirattr: 0,
        fileattr: 0,
        forkattr: libc::ATTR_CMNEXT_PRIVATESIZE,
    };
    let mut answer = Answer { length: 0, private: 0 };
    // SAFETY: the path is NUL-terminated, and both buffers are live and as large as the sizes say.
    let result = unsafe {
        libc::getattrlist(
            name.as_ptr(),
            (&raw mut wanted).cast(),
            (&raw mut answer).cast(),
            std::mem::size_of::<Answer>(),
            (FSOPT_NOFOLLOW | FSOPT_ATTR_CMN_EXTENDED) as u32,
        )
    };
    let (length, private) = (answer.length, answer.private);
    (result == 0 && length as usize >= std::mem::size_of::<Answer>()).then(|| u64::try_from(private).ok())?
}

#[cfg(all(unix, not(target_os = "macos")))]
fn private_bytes(_path: &Path) -> Option<u64> {
    None
}

/// What deleting the folder gives back, links never followed, and whether it stopped before the end. A file with
/// another name elsewhere (a hard link, as pnpm's store makes) gives nothing back.
pub(crate) fn measure(folder: &Path, until: Instant) -> (u64, bool) {
    let mut total = 0u64;
    let mut waiting = vec![folder.to_path_buf()];
    while let Some(next) = waiting.pop() {
        if Instant::now() > until {
            return (total, true);
        }
        let Ok(entries) = std::fs::read_dir(&next) else { continue };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                waiting.push(entry.path());
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if meta.nlink() > 1 {
                    continue;
                }
                let whole = meta.blocks() * 512;
                total += private_bytes(&entry.path()).map_or(whole, |private| private.min(whole));
            }
            #[cfg(not(unix))]
            {
                total += meta.len();
            }
        }
    }
    (total, false)
}

#[cfg(unix)]
fn free_space(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let name = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: a NUL-terminated path and a buffer the call fills when it answers 0.
    let stats = unsafe { (libc::statvfs(name.as_ptr(), stats.as_mut_ptr()) == 0).then(|| stats.assume_init())? };
    #[allow(clippy::unnecessary_cast)]
    Some(stats.f_bavail as u64 * stats.f_frsize as u64)
}

#[cfg(not(unix))]
fn free_space(_path: &Path) -> Option<u64> {
    None
}

// MARK: What it holds

async fn has_commit(repository: &Path, commit: &str) -> bool {
    let name = format!("{commit}^{{commit}}");
    run_git(crate::base_diff::git(repository), &["cat-file", "-e", &name], 0)
        .await
        .is_ok()
}

fn lines(bytes: Vec<u8>) -> Result<Vec<String>, Failure> {
    Ok(String::from_utf8(bytes)
        .map_err(|_| unavailable())?
        .lines()
        .map(str::to_owned)
        .collect())
}

/// `<mode> <blob>` of each changed path, as staged; None for a deleted one.
fn changed(raw: &[u8]) -> Option<Vec<(Vec<u8>, Option<String>)>> {
    // `:<old mode> <new mode> <old blob> <new blob> <status>\0<path>\0`
    let mut fields = raw.split(|&b| b == 0);
    let mut found = Vec::new();
    while let Some(head) = fields.next().filter(|f| !f.is_empty()) {
        let head = std::str::from_utf8(head).ok()?.strip_prefix(':')?;
        let words: Vec<&str> = head.split(' ').collect();
        let [_, mode, _, blob, status] = words[..] else { return None };
        let path = fields.next()?.to_vec();
        found.push((path, (status != "D").then(|| format!("{mode} {blob}"))));
    }
    Some(found)
}

/// `<mode> <blob>` by path, of a commit's whole tree.
fn tree(raw: &[u8]) -> Option<std::collections::HashMap<Vec<u8>, String>> {
    // `<mode> <type> <object>\t<path>\0`
    raw.split(|&b| b == 0)
        .filter(|entry| !entry.is_empty())
        .map(|entry| {
            let tab = entry.iter().position(|&b| b == b'\t')?;
            let words: Vec<&str> = std::str::from_utf8(&entry[..tab]).ok()?.split(' ').collect();
            let [mode, _, object] = words[..] else { return None };
            Some((entry[tab + 1..].to_vec(), format!("{mode} {object}")))
        })
        .collect()
}

/// What the copy has that would be lost with it. `published`: the commit its request's pull request is at.
pub(crate) async fn holds(copy: &Path, project: &Path, published: Option<&str>) -> Result<Holds, Failure> {
    let published = published.and_then(commit_id);
    // The published commit's objects are in the copy it was made in, or in the project folder.
    let mut home = None;
    if let Some(commit) = published {
        for repository in [copy, project] {
            if has_commit(repository, commit).await {
                home = Some((repository, commit));
                break;
            }
        }
    }
    // Commits of its own: a branch, a stash or a detached HEAD the project folder's repository doesn't have.
    let refs = [
        "for-each-ref",
        "--format=%(objecttype) %(objectname) %(*objectname)",
        "refs/heads",
        "refs/tags",
        "refs/stash",
    ];
    let here = lines(run_git(crate::base_diff::git(copy), &refs, LISTING).await?)?;
    if here.len() > MAX_REFS {
        return Ok(Holds::Unsaved);
    }
    let there: std::collections::HashSet<String> = lines(run_git(crate::base_diff::git(project), &refs, LISTING).await?)?
        .into_iter()
        .collect();
    let head = lines(run_git(crate::base_diff::git(copy), &["rev-parse", "--verify", "HEAD^{commit}"], 1024).await?)?;
    let own: std::collections::HashSet<String> = here
        .into_iter()
        .filter(|line| !there.contains(line))
        // A tag on something that isn't a commit is looked at as what it is: nothing the project has, so unsaved.
        .filter_map(|line| line.split(' ').rfind(|word| !word.is_empty()).map(str::to_owned))
        .chain(head)
        .collect();
    if own.len() > MAX_OWN_COMMITS {
        return Ok(Holds::Unsaved);
    }
    for commit in &own {
        if commit_id(commit).is_none() || has_commit(project, commit).await {
            continue;
        }
        let covered = match home {
            Some((repository, tip)) => {
                commit == tip
                    || run_git(crate::base_diff::git(repository), &["merge-base", "--is-ancestor", commit, tip], 0)
                        .await
                        .is_ok()
            }
            None => false,
        };
        if !covered {
            return Ok(Holds::Unsaved);
        }
    }
    let (scratch, head) = staged_work(copy).await?;
    let raw = run_git(
        scratch.git(copy),
        &[
            "diff",
            "--cached",
            "--raw",
            "-z",
            "--no-renames",
            "--no-abbrev",
            "--no-ext-diff",
            &head,
        ],
        LISTING,
    )
    .await?;
    let changes = changed(&raw).ok_or_else(unavailable)?;
    if changes.is_empty() {
        return Ok(Holds::Nothing);
    }
    let Some((repository, commit)) = home else {
        return Ok(Holds::Unsaved);
    };
    let listed = run_git(
        crate::base_diff::git(repository),
        &["ls-tree", "-r", "-z", "--full-tree", commit],
        LISTING,
    )
    .await?;
    let tree = tree(&listed).ok_or_else(unavailable)?;
    let same = changes.iter().all(|(path, entry)| tree.get(path) == entry.as_ref());
    Ok(if same { Holds::Published } else { Holds::Unsaved })
}

// MARK: Commands

async fn places(state: &AppState, terminals: &Terminals, thread: Uuid) -> Result<(std::path::PathBuf, std::path::PathBuf), Failure> {
    let copy = terminals.lane_copy(thread).filter(|copy| copy.is_dir()).ok_or_else(unavailable)?;
    let id = terminals.lane_project(thread).ok_or_else(unavailable)?;
    let project = state
        .projects
        .get(id)
        .await
        .ok_or_else(|| Failure::new("projectMissing", "That project isn't in Vix Code any more."))?;
    Ok((copy, project.root))
}

/// One lane's copy: what it takes, what it holds, and whether a terminal is open in it. Reads only.
#[tauri::command]
pub(crate) async fn workspace_disk(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<Terminals>>,
    thread: Uuid,
    published: Option<String>,
) -> Result<CopyDisk, Failure> {
    let (copy, project) = places(&state, &terminals, thread).await?;
    let _turn = ONE_AT_A_TIME.acquire().await.map_err(|_| unavailable())?;
    let holds = holds(&copy, &project, published.as_deref()).await.ok();
    let folder = copy.clone();
    let (bytes, more) = tauri::async_runtime::spawn_blocking(move || measure(&folder, Instant::now() + MEASURE_FOR))
        .await
        .map_err(|_| unavailable())?;
    Ok(CopyDisk {
        bytes,
        more,
        holds,
        open: terminals.lane_open(thread),
        free: free_space(&copy),
    })
}

/// Removes a lane's copy that holds nothing of its own, read again now; anything else is refused and kept. The engine
/// removes the copy (and refuses while the lane's agent works).
#[tauri::command]
pub(crate) async fn workspace_clean(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<Terminals>>,
    attachments: State<'_, Arc<crate::attachments::Store>>,
    workspaces: State<'_, Arc<Workspaces>>,
    thread: Uuid,
    published: Option<String>,
) -> Result<serde_json::Value, Failure> {
    let session = state.engine.session().await?;
    let (copy, project) = places(&state, &terminals, thread).await?;
    if terminals.lane_open(thread) {
        return Err(Failure::new("copyInUse", "A terminal is open in this copy, so it was kept."));
    }
    let _turn = ONE_AT_A_TIME.acquire().await.map_err(|_| unavailable())?;
    if !matches!(
        holds(&copy, &project, published.as_deref()).await,
        Ok(Holds::Nothing | Holds::Published)
    ) {
        return Err(Failure::new(
            "unpublishedChanges",
            "This copy has changes that aren't published, so it was kept.",
        ));
    }
    let teardown = archive_when_stopped(&session, &state.projects, &workspaces, thread).await?;
    terminals.forget_lane(thread);
    attachments.forget_thread(thread);
    workspaces.forget_lane(thread);
    Ok(serde_json::json!({ "teardown": teardown }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::process::Stdio;

    fn folder(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("vix-disk-{name}-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn git(root: &Path, args: &[&str]) -> String {
        let output = std::process::Command::new("git")
            .args(["-c", "user.email=t@example.test", "-c", "user.name=T", "-c", "commit.gpgsign=false"])
            // Git for Windows would write the files with other line endings than the test does.
            .args(["-c", "core.autocrlf=false"])
            .args(args)
            .current_dir(root)
            .stderr(Stdio::null())
            .output()
            .unwrap();
        assert!(output.status.success(), "{args:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    /// A project folder and a lane's copy of it.
    fn pair() -> (PathBuf, PathBuf) {
        let project = folder("project");
        git(&project, &["init", "-q", "-b", "main"]);
        std::fs::write(project.join("a.txt"), "one\n").unwrap();
        std::fs::write(project.join("gone.txt"), "bye\n").unwrap();
        std::fs::write(project.join(".gitignore"), "build/\n").unwrap();
        git(&project, &["add", "."]);
        git(&project, &["commit", "-q", "-m", "start"]);
        let copy = folder("copy");
        git(&copy, &["clone", "-q", project.to_str().unwrap(), "."]);
        (project, copy)
    }

    /// The copy's work as Publish commits it: a branch of its own, the copy's HEAD and index left alone.
    fn publish(repository: &Path, files: &[(&str, Option<&str>)]) -> String {
        let work = folder("publish");
        git(&work, &["clone", "-q", repository.to_str().unwrap(), "."]);
        for (name, text) in files {
            match text {
                Some(text) => std::fs::write(work.join(name), text).unwrap(),
                None => std::fs::remove_file(work.join(name)).unwrap(),
            }
        }
        git(&work, &["add", "-A"]);
        git(&work, &["commit", "-q", "-m", "work"]);
        git(&work, &["push", "-q", "origin", "HEAD:refs/heads/vixentio/work"]);
        let commit = git(&work, &["rev-parse", "HEAD"]);
        let _ = std::fs::remove_dir_all(work);
        commit
    }

    #[tokio::test]
    async fn a_copy_may_go_only_when_every_change_is_published() {
        let (project, copy) = pair();
        assert_eq!(holds(&copy, &project, None).await.unwrap(), Holds::Nothing);
        std::fs::create_dir(copy.join("build")).unwrap();
        std::fs::write(copy.join("build/out.js"), "ignored").unwrap();
        assert_eq!(
            holds(&copy, &project, None).await.unwrap(),
            Holds::Nothing,
            "ignored files go with it"
        );

        std::fs::write(copy.join("a.txt"), "two\n").unwrap();
        std::fs::write(copy.join("new.txt"), "fresh\n").unwrap();
        std::fs::remove_file(copy.join("gone.txt")).unwrap();
        assert_eq!(holds(&copy, &project, None).await.unwrap(), Holds::Unsaved);

        // Published from the project folder's repository, and from the copy's own.
        let work = [("a.txt", Some("two\n")), ("new.txt", Some("fresh\n")), ("gone.txt", None)];
        for repository in [&project, &copy] {
            let commit = publish(repository, &work);
            assert_eq!(holds(&copy, &project, Some(&commit)).await.unwrap(), Holds::Published);
            git(repository, &["update-ref", "-d", "refs/heads/vixentio/work"]);
        }

        // One more edit, a file only here, or a commit nobody has: not published any more.
        let commit = publish(&project, &work);
        std::fs::write(copy.join("a.txt"), "three\n").unwrap();
        assert_eq!(holds(&copy, &project, Some(&commit)).await.unwrap(), Holds::Unsaved);
        std::fs::write(copy.join("a.txt"), "two\n").unwrap();
        std::fs::write(copy.join("gone.txt"), "back\n").unwrap();
        assert_eq!(holds(&copy, &project, Some(&commit)).await.unwrap(), Holds::Unsaved);
        for wrong in ["main", "HEAD", "", &"f".repeat(40), "--all"] {
            assert_eq!(holds(&copy, &project, Some(wrong)).await.unwrap(), Holds::Unsaved, "{wrong}");
        }
        for path in [project, copy] {
            let _ = std::fs::remove_dir_all(path);
        }
    }

    #[tokio::test]
    async fn commits_made_in_the_copy_count_as_changes() {
        let (project, copy) = pair();
        std::fs::write(copy.join("a.txt"), "two\n").unwrap();
        git(&copy, &["commit", "-q", "-am", "by hand"]);
        assert_eq!(holds(&copy, &project, None).await.unwrap(), Holds::Unsaved, "on its branch");
        git(&copy, &["checkout", "-q", "-b", "kept"]);
        git(&copy, &["branch", "-f", "main", "HEAD~1"]);
        git(&copy, &["checkout", "-q", "main"]);
        assert_eq!(holds(&copy, &project, None).await.unwrap(), Holds::Unsaved, "on another branch");
        let tip = git(&copy, &["rev-parse", "kept"]);
        assert_eq!(
            holds(&copy, &project, Some(&tip)).await.unwrap(),
            Holds::Nothing,
            "it is the published commit"
        );
        git(&copy, &["branch", "-D", "kept"]);
        assert_eq!(holds(&copy, &project, None).await.unwrap(), Holds::Nothing);
        std::fs::write(copy.join("a.txt"), "stashed\n").unwrap();
        git(&copy, &["stash", "-q"]);
        assert_eq!(holds(&copy, &project, None).await.unwrap(), Holds::Unsaved, "a stash");
        for path in [project, copy] {
            let _ = std::fs::remove_dir_all(path);
        }
    }

    #[tokio::test]
    async fn a_folder_git_cannot_read_says_nothing() {
        let plain = folder("plain");
        std::fs::write(plain.join("a.txt"), "x").unwrap();
        assert!(holds(&plain, &plain, None).await.is_err());
        let _ = std::fs::remove_dir_all(plain);
    }

    /// Written through to the disk: until then a new file may have no blocks to count.
    fn write(path: std::path::PathBuf, bytes: Vec<u8>) {
        use std::io::Write;
        let mut file = std::fs::File::create(path).unwrap();
        file.write_all(&bytes).unwrap();
        file.sync_all().unwrap();
    }

    #[test]
    fn the_size_is_what_deleting_gives_back() {
        let root = folder("size");
        let far = Instant::now() + Duration::from_secs(30);
        assert_eq!(measure(&root, far), (0, false));
        std::fs::create_dir(root.join("deep")).unwrap();
        write(root.join("deep/own.bin"), vec![7u8; 1 << 20]);
        let (own, more) = measure(&root, far);
        assert!(!more && (1 << 20..2 << 20).contains(&own), "{own}");
        #[cfg(unix)]
        {
            // A link is never followed, and a file with another name gives nothing back.
            std::os::unix::fs::symlink("/", root.join("everything")).unwrap();
            std::fs::hard_link(root.join("deep/own.bin"), root.join("twice.bin")).unwrap();
            assert_eq!(measure(&root, far).0, 0);
            std::fs::remove_file(root.join("twice.bin")).unwrap();
        }
        assert!(measure(&root, Instant::now() - Duration::from_secs(1)).1, "out of time says so");
        assert!(free_space(&root).is_none_or(|free| free > 0));
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn blocks_shared_with_the_project_folder_do_not_count() {
        let root = folder("clone");
        let far = Instant::now() + Duration::from_secs(30);
        std::fs::create_dir(root.join("project")).unwrap();
        write(root.join("project/big.bin"), vec![7u8; 4 << 20]);
        crate::workspaces::clone_folder(&root.join("project"), &root.join("copy")).unwrap();
        let shared = measure(&root.join("copy"), far).0;
        assert!(shared < 1 << 20, "{shared}");
        write(root.join("copy/own.bin"), vec![1u8; 2 << 20]);
        assert!(measure(&root.join("copy"), far).0 >= 2 << 20);
        let _ = std::fs::remove_dir_all(root);
    }
}
