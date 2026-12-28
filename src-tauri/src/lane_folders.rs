//! Folders agents get: the person's setting, per project, that a lane's copy holds only some of a big repository's
//! folders and the files at its top (`laneFoldersV1`). The engine makes such a copy with git's sparse checkout: its index
//! still lists every file, each one it was made without marked `skip-worktree`. Whatever compares or lists a copy here
//! keeps to that: a marked file is unchanged, never deleted, and isn't in the copy.

use std::path::Path;
use std::process::Command;

use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::{
    base_diff,
    commands::AppState,
    failure::Failure,
    features::{Availability, Features},
    files,
    projects::Projects,
};

/// As the engine's `LaneFolders.maximum`.
const MOST: usize = 50;
const LIST_BYTES: usize = 64 * 1024 * 1024;

/// The folders as they're kept: each a plain folder in the project now, none inside another. None means all of them.
pub(crate) fn checked(root: &Path, folders: Vec<String>) -> Result<Vec<String>, Failure> {
    if folders.len() > MOST {
        return Err(Failure::invalid(&format!("Choose up to {MOST} folders.")));
    }
    let root = dunce::canonicalize(root).map_err(|_| Failure::new("projectMissing", "The project's folder isn't there."))?;
    let mut kept: Vec<String> = Vec::new();
    for folder in folders {
        // The folder itself, by the name it has on disk (git tells `Web` from `web`), and never through a link: the copy
        // holds the link, not what's behind it.
        let path = root.join(&folder);
        let there = files::valid(&folder) && dunce::canonicalize(&path).is_ok_and(|real| real == path && real.is_dir());
        if !there {
            let shown: String = folder.chars().filter(|c| !c.is_control()).take(80).collect();
            return Err(Failure::invalid(&format!("“{shown}” isn’t a folder in this project.")));
        }
        kept.push(folder);
    }
    kept.sort();
    kept.dedup();
    let all = kept.clone();
    kept.retain(|folder| !all.iter().any(|other| folder.starts_with(&format!("{other}/"))));
    Ok(kept)
}

/// The project's folders for a new lane's (or a coordinator's lanes') start. An engine that can't make such a copy is told
/// apart: it would give the agent the whole project without a word.
pub(crate) fn add(params: &mut Value, projects: &Projects, features: &Features, project: Uuid) -> Result<(), Failure> {
    let folders = projects.lane_folders(project);
    if folders.is_empty() {
        return Ok(());
    }
    if features.lane_folders != Availability::Available {
        return Err(Failure::new(
            "protocolMismatch",
            "Update the engine to give agents only some folders, or clear Folders agents get in Settings › Projects.",
        ));
    }
    params["folders"] = json!(folders);
    Ok(())
}

/// `git ls-files -t -z`: every listed path but the ones the copy was made without. One the agent wrote there since is on
/// disk, and git lists it as any other.
pub(crate) fn present(listed: &[u8]) -> impl Iterator<Item = &[u8]> {
    listed
        .split(|b| *b == 0)
        .filter(|entry| entry.len() > 2 && !entry.starts_with(b"S "))
        .map(|entry| &entry[2..])
}

/// Marks in `scratch`'s index (just read from the copy's HEAD) what the copy was made without, so staging the copy's files
/// into it doesn't stage those as deleted.
pub(crate) async fn mark(copy: &Path, scratch: impl Fn() -> Command) -> Result<(), Failure> {
    let listed = base_diff::run(base_diff::git(copy), &["ls-files", "-t", "-z"], LIST_BYTES).await?;
    let absent: std::collections::HashSet<&[u8]> = listed.split(|b| *b == 0).filter_map(|entry| entry.strip_prefix(b"S ")).collect();
    if absent.is_empty() {
        return Ok(());
    }
    // Only what HEAD has too: git refuses the whole list for one path that isn't there.
    let known = base_diff::run(scratch(), &["ls-files", "-z"], LIST_BYTES).await?;
    let mut input = Vec::new();
    for path in known.split(|b| *b == 0).filter(|path| absent.contains(path)) {
        input.extend_from_slice(path);
        input.push(0);
    }
    let failed = || Failure::new("comparisonUnavailable", "Couldn’t read this agent’s copy.");
    let mut child = tokio::process::Command::from(scratch())
        .args(["update-index", "-z", "--skip-worktree", "--stdin"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| failed())?;
    let mut stdin = child.stdin.take().ok_or_else(failed)?;
    let work = async {
        tokio::io::AsyncWriteExt::write_all(&mut stdin, &input).await?;
        drop(stdin);
        child.wait().await
    };
    match tokio::time::timeout(std::time::Duration::from_secs(60), work).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        _ => Err(failed()),
    }
}

/// Every project's folders, by project; one that isn't here gives agents everything.
#[tauri::command]
pub(crate) async fn project_folders(state: State<'_, AppState>) -> Result<Value, Failure> {
    Ok(json!(state.projects.all_lane_folders()))
}

/// Sets a project's folders (none: everything) for lanes started from now on, and answers them as kept.
#[tauri::command]
pub(crate) async fn project_folders_set(state: State<'_, AppState>, project: Uuid, folders: Vec<String>) -> Result<Vec<String>, Failure> {
    let root = crate::start_point::project_root(&state, project).await?;
    let folders = checked(&root, folders)?;
    state.projects.set_lane_folders(project, folders.clone())?;
    Ok(folders)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::base_diff::tests::Repo;

    /// A copy as the engine makes it: `web/` and the files at the top; `api/` isn't there.
    fn copy() -> Repo {
        let repo = Repo::new();
        for folder in ["web", "api/deep"] {
            std::fs::create_dir_all(repo.0.join(folder)).unwrap();
        }
        for path in ["web/page", "api/server", "api/other", "api/deep/core"] {
            repo.write(path, b"before\n");
        }
        repo.git(&["add", "."]);
        repo.git(&["commit", "-qm", "Folders"]);
        repo.git(&["branch", "main"]);
        std::fs::write(repo.0.join(".git/info/sparse-checkout"), "/*\n!/*/\n/web/\n").unwrap();
        repo.git(&["config", "core.sparseCheckout", "true"]);
        repo.git(&["config", "core.sparseCheckoutCone", "false"]);
        repo.git(&["read-tree", "-m", "-u", "HEAD"]);
        assert!(!repo.0.join("api").exists() && repo.0.join("web/page").exists());
        repo
    }

    async fn in_composer(root: &Path) -> Vec<String> {
        crate::lane_files::files_in(root, "", None).await.unwrap().files
    }

    #[test]
    fn folders_are_plain_ones_in_the_project() {
        let repo = Repo::new();
        std::fs::create_dir_all(repo.0.join("packages/ui/src")).unwrap();
        std::fs::create_dir_all(repo.0.join("app/[id]")).unwrap();
        let set = |folders: &[&str]| checked(&repo.0, folders.iter().map(|f| f.to_string()).collect());
        assert_eq!(
            set(&["packages/ui/src", "packages/ui", "app/[id]", "packages/ui"]).unwrap(),
            ["app/[id]", "packages/ui"]
        );
        assert!(set(&[]).unwrap().is_empty());
        for wrong in [
            "", "/", "/app", "app/", "../app", "app/..", "./app", ".git", "file", "gone", "app\n",
        ] {
            assert_eq!(set(&[wrong]).unwrap_err().reason, "invalidInput", "{wrong:?}");
        }
        #[cfg(target_os = "macos")]
        assert!(set(&["Packages"]).is_err());
        assert!(set(&vec!["app"; MOST + 1]).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(repo.0.join("packages"), repo.0.join("link")).unwrap();
            assert!(set(&["link"]).is_err() && set(&["link/ui"]).is_err());
        }
    }

    #[tokio::test]
    async fn a_file_that_isnt_in_the_copy_is_never_saved_as_deleted() {
        let repo = copy();
        assert_eq!(crate::workspaces::uncommitted_patch(&repo.0).await.unwrap(), None);
        let index = std::fs::read(repo.0.join(".git/index")).unwrap();
        repo.write("web/page", b"after\n");
        std::fs::remove_file(repo.0.join("removed")).unwrap();
        // The agent wrote over one it couldn't see, and a new one beside it.
        std::fs::create_dir(repo.0.join("api")).unwrap();
        repo.write("api/server", b"mine\n");
        repo.write("api/new", b"new\n");
        let patch = crate::workspaces::uncommitted_patch(&repo.0).await.unwrap().unwrap();
        let patch = String::from_utf8(patch).unwrap();
        let mut changed: Vec<_> = patch.lines().filter_map(|line| line.strip_prefix("diff --git a/")).collect();
        changed.sort();
        assert_eq!(
            changed,
            [
                "api/new b/api/new",
                "api/server b/api/server",
                "removed b/removed",
                "web/page b/web/page"
            ]
        );
        assert_eq!(patch.matches("deleted file mode").count(), 1);
        assert!(patch.contains("-before\n+mine"));
        assert_eq!(std::fs::read(repo.0.join(".git/index")).unwrap(), index);
    }

    #[tokio::test]
    async fn the_base_comparison_calls_it_unchanged() {
        let repo = copy();
        let changed = |value: Value| {
            let mut paths: Vec<_> = value["files"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| c["path"].as_str().unwrap().to_owned())
                .collect();
            paths.sort();
            paths
        };
        assert!(changed(base_diff::compare(&repo.0, None).await.unwrap()).is_empty());
        repo.write("web/page", b"after\n");
        assert_eq!(changed(base_diff::compare(&repo.0, None).await.unwrap()), ["web/page"]);
        std::fs::create_dir(repo.0.join("api")).unwrap();
        repo.write("api/server", b"mine\n");
        assert_eq!(
            changed(base_diff::compare(&repo.0, None).await.unwrap()),
            ["api/server", "web/page"]
        );
        repo.write("api/new", b"new\n");
        assert_eq!(
            changed(base_diff::compare(&repo.0, None).await.unwrap()),
            ["api/new", "api/server", "web/page"]
        );
        let one = base_diff::compare(&repo.0, Some("api/server")).await.unwrap();
        assert!(one["diff"].as_str().unwrap().contains("-before\n+mine"));
    }

    #[tokio::test]
    async fn the_file_lists_show_what_is_there() {
        let repo = copy();
        let all = ["file", "removed", "web/page"];
        let sorted = |mut files: Vec<String>| {
            files.sort();
            files
        };
        assert_eq!(sorted(files::list(&repo.0, false).await.unwrap()), all);
        assert_eq!(sorted(in_composer(&repo.0).await), all);
        std::fs::create_dir(repo.0.join("api")).unwrap();
        repo.write("api/server", b"mine\n");
        assert_eq!(
            sorted(files::list(&repo.0, true).await.unwrap()),
            ["api/server", "file", "removed", "web/page"]
        );
        assert_eq!(sorted(in_composer(&repo.0).await), ["api/server", "file", "removed", "web/page"]);
    }

    #[tokio::test]
    async fn a_start_carries_the_projects_folders_or_is_refused() {
        let repo = Repo::new();
        std::fs::create_dir(repo.0.join("web")).unwrap();
        let file = std::env::temp_dir().join(format!("vix-folders-{}.json", Uuid::new_v4()));
        let projects = Projects::load(file.clone());
        let id = projects.add(&repo.0).await.unwrap().id;
        let new = Features::from_hello(&json!({ "capabilities": ["laneFoldersV1"] }), false);
        let old = Features::from_hello(&json!({ "capabilities": [] }), false);
        let mut params = json!({});
        add(&mut params, &projects, &old, id).unwrap();
        assert_eq!(params, json!({}));
        assert!(!std::fs::read_to_string(&file).unwrap().contains("lane_folders"));
        projects.set_lane_folders(id, vec!["web".into()]).unwrap();
        assert!(projects.set_lane_folders(Uuid::new_v4(), vec!["web".into()]).is_err());
        let again = Projects::load(file.clone());
        add(&mut params, &again, &new, id).unwrap();
        assert_eq!(params, json!({ "folders": ["web"] }));
        assert_eq!(add(&mut params, &again, &old, id).unwrap_err().reason, "protocolMismatch");
        again.set_lane_folders(id, vec![]).unwrap();
        assert!(again.all_lane_folders().is_empty());
        again.set_lane_folders(id, vec!["web".into()]).unwrap();
        // Kept for a project that's removed, until its data is.
        again.remove(id).await.unwrap();
        assert_eq!(Projects::load(file.clone()).all_lane_folders()[&id], ["web"]);
        again.erase(id).unwrap();
        assert!(Projects::load(file.clone()).all_lane_folders().is_empty());
        let _ = std::fs::remove_file(file);
    }
}
