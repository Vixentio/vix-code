//! What git already knows about a project's folder, read only: its other worktrees (Settings › Projects), and where
//! it stands before a goal's request starts (docs/goals.md › Before a request starts). Nothing here fetches, or moves,
//! adds, prunes, locks or changes a worktree.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::base_diff::{git, run};
use crate::commands::AppState;
use crate::failure::Failure;
use crate::projects::validate_folder;
use crate::start_point::project_root;

/// Worktrees shown for one project.
const MOST: usize = 50;
const LIST_BYTES: usize = 1024 * 1024;
const STATUS_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Worktree {
    folder: String,
    /// `refs/heads/…`; none for a detached one.
    branch: Option<String>,
    /// Its commit, shortened.
    head: String,
    locked: bool,
    /// Git says its folder is gone.
    missing: bool,
    /// Whether it holds changes that aren't committed; none when that couldn't be read.
    changed: Option<bool>,
}

/// `git worktree list --porcelain -z`: attributes end with a NUL, worktrees with an empty one. The first is the
/// repository's main one. A bare one has no files, so it isn't a worktree to work in.
fn parse(data: &[u8]) -> Vec<Worktree> {
    let mut found = Vec::new();
    let mut reading: Option<Worktree> = None;
    let mut bare = false;
    for field in data.split(|byte| *byte == 0) {
        if field.is_empty() {
            found.extend(reading.take().filter(|_| !bare));
            bare = false;
            continue;
        }
        // A folder whose name isn't UTF-8 can't be named to the page.
        let Ok(field) = std::str::from_utf8(field) else {
            reading = None;
            continue;
        };
        let (word, value) = field.split_once(' ').unwrap_or((field, ""));
        if word == "worktree" {
            reading = Some(Worktree {
                folder: value.to_owned(),
                ..Worktree::default()
            });
            continue;
        }
        let Some(worktree) = &mut reading else { continue };
        match word {
            "HEAD" => worktree.head = value.chars().take(8).collect(),
            "branch" => worktree.branch = Some(value.to_owned()),
            "locked" => worktree.locked = true,
            "prunable" => worktree.missing = true,
            "bare" => bare = true,
            _ => {}
        }
    }
    found
}

/// The project's other worktrees, without its own folder and without anything Vix Code keeps for itself.
fn others(found: Vec<Worktree>, root: &Path, own: &Path) -> Vec<Worktree> {
    let real = |path: &Path| dunce::canonicalize(path).unwrap_or_else(|_| path.to_owned());
    let (root, own) = (real(root), real(own));
    found
        .into_iter()
        .filter(|worktree| {
            let folder = real(Path::new(&worktree.folder));
            folder != root && !folder.starts_with(&own)
        })
        .take(MOST)
        .collect()
}

/// Whether the folder still belongs to this repository: another one may sit where a worktree was.
async fn belongs(folder: &Path, root: &Path) -> bool {
    let Ok(data) = run(git(folder), &["rev-parse", "--path-format=absolute", "--git-common-dir"], 8192).await else {
        return false;
    };
    let common = std::str::from_utf8(&data).map(|text| PathBuf::from(text.trim_end_matches(['\n', '\r'])));
    matches!((common.map(dunce::canonicalize), dunce::canonicalize(root.join(".git"))), (Ok(Ok(common)), Ok(ours)) if common == ours)
}

async fn changed(folder: &Path, root: &Path) -> Option<bool> {
    if !belongs(folder, root).await {
        return None;
    }
    let args = ["status", "--porcelain", "-z", "--untracked-files=normal", "--ignore-submodules=all"];
    run(git(folder), &args, STATUS_BYTES).await.ok().map(|data| !data.is_empty())
}

async fn list(root: &Path, own: &Path) -> Result<Vec<Worktree>, Failure> {
    let data = run(git(root), &["worktree", "list", "--porcelain", "-z"], LIST_BYTES)
        .await
        .map_err(|_| Failure::new("worktreesUnavailable", "Couldn't list this project's worktrees."))?;
    let mut worktrees = others(parse(&data), root, own);
    let mut reads = tokio::task::JoinSet::new();
    for (at, worktree) in worktrees.iter().enumerate().filter(|(_, worktree)| !worktree.missing) {
        let (folder, root) = (PathBuf::from(&worktree.folder), root.to_owned());
        reads.spawn(async move { (at, changed(&folder, &root).await) });
    }
    while let Some(read) = reads.join_next().await {
        if let Ok((at, changed)) = read {
            worktrees[at].changed = changed;
        }
    }
    Ok(worktrees)
}

#[tauri::command]
pub(crate) async fn project_worktrees(app: AppHandle, state: State<'_, AppState>, project: Uuid) -> Result<Vec<Worktree>, Failure> {
    let own = app
        .path()
        .app_data_dir()
        .map_err(|_| Failure::new("worktreesUnavailable", "Couldn't list this project's worktrees."))?;
    list(&project_root(&state, project).await?, &own).await
}

/// Where a project's folder stands, from what is on this computer: a remote is only as new as its last fetch.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Ready {
    folder: bool,
    repository: bool,
    /// The remote branch the starting branch follows (`refs/remotes/…`), when it follows one.
    upstream: Option<String>,
    /// Commits the last fetch saw there that the starting branch doesn't have.
    behind: u64,
}

async fn ready(root: &Path, reference: Option<&str>) -> Ready {
    if let Err(failure) = validate_folder(root) {
        return Ready {
            folder: failure.reason != "folderMissing",
            ..Ready::default()
        };
    }
    let mut ready = Ready {
        folder: true,
        repository: true,
        ..Ready::default()
    };
    let line = |data: Vec<u8>| {
        String::from_utf8(data)
            .ok()
            .map(|text| text.trim_end().to_owned())
            .filter(|text| !text.is_empty())
    };
    // The branch the request starts from: the one named, else the one checked out. A detached one follows nothing.
    let branch = match reference {
        Some(reference) => Some(reference.to_owned()),
        None => run(git(root), &["symbolic-ref", "-q", "HEAD"], 1024).await.ok().and_then(line),
    };
    let Some(branch) = branch.filter(|branch| branch.starts_with("refs/heads/") && !branch.contains(['*', '?', '[', '\\'])) else {
        return ready;
    };
    let read = run(git(root), &["for-each-ref", "--format=%(upstream)", &branch], 4096).await;
    let Some(upstream) = read.ok().and_then(line).filter(|name| name.starts_with("refs/remotes/")) else {
        return ready;
    };
    let count = run(git(root), &["rev-list", "--count", &format!("{branch}..{upstream}"), "--"], 64).await;
    ready.behind = count.ok().and_then(line).and_then(|count| count.parse().ok()).unwrap_or(0);
    ready.upstream = Some(upstream);
    ready
}

#[tauri::command]
pub(crate) async fn project_ready(state: State<'_, AppState>, project: Uuid, reference: Option<String>) -> Result<Ready, Failure> {
    Ok(ready(&project_root(&state, project).await?, reference.as_deref()).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn listed(text: &str) -> Vec<Worktree> {
        parse(text.replace('\n', "\0").as_bytes())
    }

    #[test]
    fn a_list_is_read_with_spaces_detached_bare_locked_and_prunable_ones() {
        let found = listed(
            "worktree /work/web app\nHEAD 1111111122222222333333334444444455555555\nbranch refs/heads/main\n\n\
             worktree /work/web app fix/login page\nHEAD 2222222222222222333333334444444455555555\nbranch refs/heads/fix/login\n\n\
             worktree /work/look\nHEAD 3333333322222222333333334444444455555555\ndetached\n\n\
             worktree /work/kept\nHEAD 4444444422222222333333334444444455555555\nbranch refs/heads/kept\nlocked on a disk that\nnew word\n\n\
             worktree /work/gone\nHEAD 5555555522222222333333334444444455555555\nbranch refs/heads/gone\nlocked\nprunable gitdir file points to non-existent location\n\n\
             worktree /work/store.git\nbare\n\n",
        );
        let folders: Vec<_> = found.iter().map(|w| w.folder.as_str()).collect();
        assert_eq!(
            folders,
            [
                "/work/web app",
                "/work/web app fix/login page",
                "/work/look",
                "/work/kept",
                "/work/gone"
            ]
        );
        assert_eq!(found[1].branch.as_deref(), Some("refs/heads/fix/login"));
        assert_eq!((found[2].branch.as_deref(), found[2].head.as_str()), (None, "33333333"));
        assert_eq!((found[3].locked, found[3].missing), (true, false));
        assert_eq!((found[4].locked, found[4].missing), (true, true));
        assert!(found.iter().all(|w| w.changed.is_none()));
    }

    #[test]
    fn a_folder_name_with_a_line_break_or_not_utf8_is_never_misread() {
        let found = parse(
            b"worktree /work/a\nworktree /etc\0HEAD 11\0detached\0\0worktree /work/\xff\0HEAD 22\0detached\0\0worktree /b\0detached\0\0",
        );
        let folders: Vec<_> = found.iter().map(|w| w.folder.as_str()).collect();
        assert_eq!(folders, ["/work/a\nworktree /etc", "/b"]);
        assert!(parse(b"").is_empty());
        assert!(parse(b"HEAD 11\0branch refs/heads/x\0\0").is_empty());
    }

    #[test]
    fn the_projects_own_folder_and_vix_codes_lanes_are_left_out() {
        let found = listed(
            "worktree /work/web\ndetached\n\nworktree /data/Engine/hosted/Agents/a/copy\ndetached\n\nworktree /database/x\ndetached\n\n",
        );
        let left = others(found, Path::new("/work/web"), Path::new("/data"));
        assert_eq!(left.iter().map(|w| w.folder.as_str()).collect::<Vec<_>>(), ["/database/x"]);
        let many = (0..80).map(|n| format!("worktree /w/{n}\ndetached\n\n")).collect::<String>();
        assert_eq!(others(listed(&many), Path::new("/p"), Path::new("/data")).len(), MOST);
    }

    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("vix-worktrees-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Folder(dunce::canonicalize(path).unwrap())
        }
        fn repository(&self, name: &str) -> PathBuf {
            let root = self.0.join(name);
            std::fs::create_dir_all(&root).unwrap();
            command(&root, &["init", "-q", "-b", "main"]);
            commit(&root, "first");
            root
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn command(root: &Path, args: &[&str]) {
        let status = Command::new("git")
            .current_dir(root)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", if cfg!(windows) { "NUL" } else { "/dev/null" })
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.test",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .output()
            .unwrap()
            .status;
        assert!(status.success(), "{args:?}");
    }

    fn commit(root: &Path, words: &str) {
        std::fs::write(root.join("file.txt"), words).unwrap();
        command(root, &["add", "."]);
        command(root, &["commit", "-q", "-m", words]);
    }

    #[tokio::test]
    async fn real_worktrees_are_listed_with_their_changes_and_nothing_is_written() {
        let folder = Folder::new();
        let root = folder.repository("web app");
        for (name, branch) in [
            ("clean one", "clean"),
            ("edited", "edited"),
            ("gone", "gone"),
            ("swapped", "swapped"),
            ("data/lane", "lane"),
        ] {
            command(
                &root,
                &["worktree", "add", "-q", "-b", branch, folder.0.join(name).to_str().unwrap()],
            );
        }
        std::fs::write(folder.0.join("edited/new.txt"), "x").unwrap();
        std::fs::remove_dir_all(folder.0.join("gone")).unwrap();
        // Another repository now sits where a worktree was.
        std::fs::remove_dir_all(folder.0.join("swapped")).unwrap();
        folder.repository("swapped");
        let index = std::fs::read(root.join(".git/worktrees/edited/index")).unwrap();

        let found = list(&root, &folder.0.join("data")).await.unwrap();
        let mut rows: Vec<_> = found
            .iter()
            .map(|w| (w.branch.as_deref().unwrap().trim_start_matches("refs/heads/"), w.missing, w.changed))
            .collect();
        rows.sort();
        assert_eq!(
            rows.iter().map(|row| row.0).collect::<Vec<_>>(),
            ["clean", "edited", "gone", "swapped"]
        );
        assert_eq!(rows[0], ("clean", false, Some(false)));
        assert_eq!(rows[1], ("edited", false, Some(true)));
        assert_eq!(rows[2], ("gone", true, None));
        assert_eq!(rows[3].2, None, "a folder that isn't a worktree of this repository says nothing");
        assert!(root.join(".git/worktrees/gone").exists(), "nothing is pruned");
        assert_eq!(std::fs::read(root.join(".git/worktrees/edited/index")).unwrap(), index);
    }

    #[tokio::test]
    async fn a_project_is_ready_or_says_what_is_missing() {
        let folder = Folder::new();
        assert_eq!(ready(&folder.0.join("nowhere"), None).await, Ready::default());
        let plain = folder.0.join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        assert_eq!(
            (ready(&plain, None).await.folder, ready(&plain, None).await.repository),
            (true, false)
        );

        let origin = folder.repository("origin");
        command(&folder.0, &["clone", "-q", "origin", "clone"]);
        let clone = folder.0.join("clone");
        assert_eq!(ready(&clone, None).await.behind, 0);
        commit(&origin, "second");
        commit(&origin, "third");
        // Only what was fetched counts: nothing here asks the remote.
        assert_eq!(ready(&clone, None).await.behind, 0);
        command(&clone, &["fetch", "-q"]);
        let behind = ready(&clone, None).await;
        assert_eq!((behind.behind, behind.upstream.as_deref()), (2, Some("refs/remotes/origin/main")));
        // A named branch is read instead of the one checked out; one that follows nothing says nothing.
        command(&clone, &["branch", "--no-track", "alone"]);
        assert_eq!(ready(&clone, Some("refs/heads/alone")).await.upstream, None);
        assert_eq!(ready(&clone, Some("refs/heads/main")).await.behind, 2);
        for odd in ["refs/heads/*", "--exec=x", "main", "refs/remotes/origin/main"] {
            assert_eq!(ready(&clone, Some(odd)).await.upstream, None, "{odd}");
        }
        command(&clone, &["checkout", "-q", "--detach"]);
        assert_eq!(
            ready(&clone, None).await,
            Ready {
                folder: true,
                repository: true,
                ..Ready::default()
            }
        );
    }
}
