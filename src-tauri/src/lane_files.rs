//! The composer's `@`: the files of a lane's copy, so the person can reference one. Git lists them, so
//! `.gitignore` holds; every path stays relative to the copy, and nothing outside it is ever answered.
//!
//! - **Only the lane's own copy.** The folder comes from `Terminals::lane_copy` and is checked again (still a
//!   directory, still the same canonical path) before git runs in it.
//! - **Bounded.** Git's output is read up to `MOST_OUTPUT` within `TIMEOUT`, at most `MOST_PATHS` paths are kept, a
//!   query is at most `MOST_QUERY` characters and an answer at most `MOST_LIMIT` files.
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::State;
use tokio::io::AsyncReadExt;
use uuid::Uuid;

use crate::{base_diff::git, failure::Failure, terminal::Terminals};

const MOST_PATHS: usize = 50_000;
const MOST_OUTPUT: usize = 8 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(15);
const MOST_QUERY: usize = 200;
const DEFAULT_LIMIT: u32 = 50;
const MOST_LIMIT: u32 = 200;

fn copy_unavailable() -> Failure {
    Failure::new("copyUnavailable", "This agent's copy isn't available.")
}

fn unavailable() -> Failure {
    Failure::new("filesUnavailable", "Couldn't list this agent's files.")
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Files {
    pub(crate) files: Vec<String>,
    /// The paths listed (after the checks), not only those answered.
    total: usize,
    /// `MOST_PATHS` or `MOST_OUTPUT` cut the list short.
    truncated: bool,
}

/// The recorded copy, only if it's still a directory at the same canonical path.
fn checked(copy: &Path) -> Result<PathBuf, Failure> {
    match dunce::canonicalize(copy) {
        Ok(canonical) if canonical == copy && canonical.is_dir() => Ok(canonical),
        _ => Err(copy_unavailable()),
    }
}

/// Git's NUL-separated list of tracked and untracked, not ignored files, and whether its output bound cut it short.
/// No stderr or repository text reaches the webview.
async fn list(root: &Path) -> Result<(Vec<u8>, bool), Failure> {
    let mut cmd = git(root);
    cmd.args(["ls-files", "-t", "-z", "--cached", "--others", "--exclude-standard"]);
    let mut child = tokio::process::Command::from(cmd)
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| unavailable())?;
    let out = child.stdout.take().ok_or_else(unavailable)?;
    // A timeout drops the child, which kills it.
    tokio::time::timeout(TIMEOUT, async move {
        let mut bytes = Vec::new();
        out.take(MOST_OUTPUT as u64 + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| unavailable())?;
        if bytes.len() > MOST_OUTPUT {
            let _ = child.start_kill();
            let _ = child.wait().await;
            // Only whole entries: up to the last separator within the bound.
            let end = bytes[..MOST_OUTPUT].iter().rposition(|b| *b == 0).map_or(0, |at| at + 1);
            bytes.truncate(end);
            return Ok((bytes, true));
        }
        let status = child.wait().await.map_err(|_| unavailable())?;
        if !status.success() {
            return Err(unavailable());
        }
        Ok((bytes, false))
    })
    .await
    .map_err(|_| unavailable())?
}

/// A path git listed that may be shown: relative, inside the copy, never in `.git`.
fn usable(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && !Path::new(path).is_absolute()
        && !path.get(..5).is_some_and(|start| start.eq_ignore_ascii_case(".git/"))
        && path.split('/').all(|part| !part.is_empty() && part != "." && part != "..")
}

/// The usable paths of git's output, at most `MOST_PATHS`, and whether that bound cut them short.
fn paths(bytes: &[u8]) -> (Vec<String>, bool) {
    let mut kept = Vec::new();
    for entry in bytes.split(|b| *b == 0).filter(|entry| !entry.is_empty()) {
        let Ok(path) = std::str::from_utf8(entry) else { continue };
        if !usable(path) {
            continue;
        }
        if kept.len() == MOST_PATHS {
            return (kept, true);
        }
        kept.push(path.to_owned());
    }
    (kept, false)
}

fn is_subsequence(needle: &str, haystack: &str) -> bool {
    let mut rest = haystack.chars();
    needle.chars().all(|wanted| rest.any(|c| c == wanted))
}

/// The paths that match `query`, best first, at most `limit`. Case-insensitive; an empty query lists the shortest
/// paths first. Otherwise: the file name starts with it, then contains it, then the path contains it, then the
/// query's characters appear in order in the path. Ties go to the shorter path, then alphabetical.
pub(crate) fn rank(paths: &[String], query: &str, limit: usize) -> Vec<String> {
    let query: String = query.trim().chars().take(MOST_QUERY).collect::<String>().to_lowercase();
    let mut found: Vec<(u8, &str)> = paths
        .iter()
        .filter_map(|path| {
            if query.is_empty() {
                return Some((0, path.as_str()));
            }
            let lower = path.to_lowercase();
            let name = lower.rsplit('/').next().unwrap_or(&lower);
            let tier = if name.starts_with(&query) {
                0
            } else if name.contains(&query) {
                1
            } else if lower.contains(&query) {
                2
            } else if is_subsequence(&query, &lower) {
                3
            } else {
                return None;
            };
            Some((tier, path.as_str()))
        })
        .collect();
    found.sort_unstable_by(|a, b| (a.0, a.1.len(), a.1).cmp(&(b.0, b.1.len(), b.1)));
    found.into_iter().take(limit).map(|(_, path)| path.to_owned()).collect()
}

pub(crate) async fn files_in(root: &Path, query: &str, limit: Option<u32>) -> Result<Files, Failure> {
    let (bytes, cut) = list(root).await?;
    let bytes = crate::lane_folders::present(&bytes).collect::<Vec<_>>().join(&0);
    let (paths, over) = paths(&bytes);
    let limit = limit.unwrap_or(DEFAULT_LIMIT).min(MOST_LIMIT) as usize;
    Ok(Files {
        files: rank(&paths, query, limit),
        total: paths.len(),
        truncated: cut || over,
    })
}

/// `{ files, total, truncated }`: the lane's files matching `query`, relative to its copy.
#[tauri::command]
pub async fn lane_files(terminals: State<'_, Arc<Terminals>>, thread: Uuid, query: String, limit: Option<u32>) -> Result<Files, Failure> {
    let copy = terminals.lane_copy(thread).ok_or_else(copy_unavailable)?;
    let root = checked(&copy)?;
    files_in(&root, &query, limit).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn owned(paths: &[&str]) -> Vec<String> {
        paths.iter().map(|p| (*p).to_owned()).collect()
    }

    #[test]
    fn an_empty_query_lists_the_shortest_paths_first_then_alphabetically() {
        let paths = owned(&["src/b.rs", "README.md", "a.rs", "src/a.rs", "z.rs"]);
        assert_eq!(
            rank(&paths, "  ", 50),
            owned(&["a.rs", "z.rs", "src/a.rs", "src/b.rs", "README.md"])
        );
        assert_eq!(rank(&paths, "", 2), owned(&["a.rs", "z.rs"]));
        assert!(rank(&paths, "", 0).is_empty());
    }

    #[test]
    fn matches_rank_by_name_start_then_name_then_path_then_characters_in_order() {
        let paths = owned(&[
            "docs/old-store.md",       // name contains it, shorter than restore.ts
            "app/src/store.ts",        // name starts with it
            "store/index.ts",          // only the path contains it
            "s/t/o/r/e.txt",           // only in order
            "app/src/restore.ts",      // name contains it
            "app/src/model/thread.ts", // no match
            "Store.md",                // name starts with it, case-insensitive, shorter
        ]);
        assert_eq!(
            rank(&paths, "STORE", 50),
            owned(&[
                "Store.md",
                "app/src/store.ts",
                "docs/old-store.md",
                "app/src/restore.ts",
                "store/index.ts",
                "s/t/o/r/e.txt",
            ])
        );
        assert_eq!(rank(&paths, "store", 1), owned(&["Store.md"]));
        assert!(rank(&paths, "nothing-like-this", 50).is_empty());
        // Ties within a tier: the shorter path, then alphabetical.
        assert_eq!(
            rank(&owned(&["b/x.rs", "a/x.rs", "x.rs"]), "x", 50),
            owned(&["x.rs", "a/x.rs", "b/x.rs"])
        );
    }

    #[test]
    fn a_long_query_is_cut_to_its_bound() {
        let long = "a".repeat(MOST_QUERY + 50);
        let path = "a".repeat(MOST_QUERY);
        assert_eq!(rank(std::slice::from_ref(&path), &long, 50), vec![path]);
    }

    #[test]
    fn only_relative_paths_inside_the_copy_are_kept() {
        for path in ["src/main.rs", "a", ".gitignore", ".github/workflows/ci.yml", "dir/.git-keep"] {
            assert!(usable(path), "{path}");
        }
        for path in [
            "",
            "/etc/passwd",
            "../outside",
            "src/../../outside",
            "src//main.rs",
            "src/",
            "./a",
            ".git/config",
            ".GIT/HEAD",
            "a\\b",
        ] {
            assert!(!usable(path), "{path}");
        }
        let mut bytes = b"src/a.rs\0../up\0\xff\xfe.rs\0.git/HEAD\0b.rs\0".to_vec();
        assert_eq!(paths(&bytes), (owned(&["src/a.rs", "b.rs"]), false));
        bytes.clear();
        for n in 0..MOST_PATHS + 3 {
            bytes.extend_from_slice(format!("f{n}\0").as_bytes());
        }
        let (kept, truncated) = paths(&bytes);
        assert_eq!((kept.len(), truncated), (MOST_PATHS, true));
        let (kept, truncated) = paths(&bytes[..bytes.len() - "f50002\0".len() - "f50001\0".len() - "f50000\0".len()]);
        assert_eq!((kept.len(), truncated), (MOST_PATHS, false));
    }

    struct Scratch(PathBuf);

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn scratch() -> Scratch {
        let path = std::env::temp_dir().join(format!("lane-files-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Scratch(dunce::canonicalize(&path).unwrap())
    }

    #[test]
    fn the_copy_must_still_be_the_same_directory() {
        let dir = scratch();
        assert_eq!(checked(&dir.0).unwrap(), dir.0);
        fs::create_dir(dir.0.join("sub")).unwrap();
        // Written out: on Windows `join` would take the `..` away itself.
        let slash = std::path::MAIN_SEPARATOR;
        let around = PathBuf::from(format!("{}{slash}sub{slash}..", dir.0.display()));
        assert_eq!(checked(&around).unwrap_err().reason, "copyUnavailable");
        assert_eq!(checked(&dir.0.join("missing")).unwrap_err().reason, "copyUnavailable");
        fs::write(dir.0.join("file"), b"x").unwrap();
        assert_eq!(checked(&dir.0.join("file")).unwrap_err().reason, "copyUnavailable");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.0.join("sub"), dir.0.join("link")).unwrap();
            assert_eq!(checked(&dir.0.join("link")).unwrap_err().reason, "copyUnavailable");
        }
    }

    #[tokio::test]
    async fn git_lists_tracked_and_untracked_files_but_not_ignored_ones() {
        let dir = scratch();
        let run = |args: &[&str]| assert!(git(&dir.0).args(args).status().unwrap().success(), "{args:?}");
        run(&["init", "-q"]);
        fs::create_dir(dir.0.join("src")).unwrap();
        fs::write(dir.0.join(".gitignore"), b"ignored.txt\nbuild/\n").unwrap();
        fs::write(dir.0.join("src/main.rs"), b"fn main() {}\n").unwrap();
        run(&["add", ".gitignore", "src/main.rs"]);
        fs::write(dir.0.join("notes.md"), b"untracked\n").unwrap();
        fs::write(dir.0.join("ignored.txt"), b"ignored\n").unwrap();
        fs::create_dir(dir.0.join("build")).unwrap();
        fs::write(dir.0.join("build/out.bin"), b"ignored\n").unwrap();

        let all = files_in(&dir.0, "", None).await.unwrap();
        assert_eq!(
            all,
            Files {
                files: owned(&["notes.md", ".gitignore", "src/main.rs"]),
                total: 3,
                truncated: false,
            }
        );
        let found = files_in(&dir.0, "MAIN", Some(1)).await.unwrap();
        assert_eq!((found.files, found.total), (owned(&["src/main.rs"]), 3));
        // A limit past the bound is held to it.
        assert_eq!(files_in(&dir.0, "", Some(10_000)).await.unwrap().files.len(), 3);
        // A folder that isn't a repository is an honest failure, not an empty list.
        let plain = scratch();
        assert_eq!(files_in(&plain.0, "", None).await.unwrap_err().reason, "filesUnavailable");
    }
}
