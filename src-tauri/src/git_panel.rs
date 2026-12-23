//! Git actions share a writer with Publish. Reads never run external diffs or text converters.
use crate::{
    base_diff::{self, git, run},
    commands::AppState,
    failure::Failure,
    features::Availability,
    files,
    terminal::Terminals,
    terminal_page::plain,
    terminal_saved::redact,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path, process::Command, sync::Arc, time::Duration};
use tauri::State;
use uuid::Uuid;

pub(crate) static WRITER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
const LIMIT: usize = 512 * 1024;

fn invalid() -> Failure {
    Failure::invalid("The branch or files changed. Refresh and check your selection.")
}

fn read(root: &Path) -> Command {
    let mut cmd = git(root);
    cmd.args(["--git-dir=.git", "--work-tree=."]);
    cmd
}

#[derive(Serialize)]
pub(crate) struct Status {
    branch: String,
    upstream: Option<String>,
    ahead: usize,
    behind: usize,
    branches: Vec<String>,
    pub(crate) changes: BTreeMap<String, String>,
    protected: Vec<String>,
    unborn: bool,
    /// The project has an `origin`: without one nothing can be pulled, pushed or brought in. Its address stays here.
    remote: bool,
}

pub(crate) async fn status(root: &Path) -> Result<Status, Failure> {
    let output = run(
        read(root),
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignore-submodules=all",
        ],
        8 * 1024 * 1024,
    )
    .await
    .map_err(|_| Failure::new("statusFailed", "Couldn’t read Git status in this folder."))?;
    let mut s = Status {
        branch: String::new(),
        upstream: None,
        ahead: 0,
        behind: 0,
        branches: vec![],
        changes: BTreeMap::new(),
        protected: vec![],
        unborn: false,
        remote: false,
    };
    for row in output.split(|b| *b == 0).filter(|b| !b.is_empty()) {
        let row = std::str::from_utf8(row).map_err(|_| invalid())?;
        if let Some(name) = row.strip_prefix("# branch.head ") {
            s.branch = name.to_owned();
        } else if let Some(name) = row.strip_prefix("# branch.upstream ") {
            s.upstream = Some(name.to_owned());
        } else if let Some(counts) = row.strip_prefix("# branch.ab +") {
            let (a, b) = counts.split_once(" -").ok_or_else(invalid)?;
            s.ahead = a.parse().map_err(|_| invalid())?;
            s.behind = b.parse().map_err(|_| invalid())?;
        } else if row == "# branch.oid (initial)" {
            s.unborn = true;
        } else if !row.starts_with('#') {
            let (name, code) = if let Some(path) = row.strip_prefix("? ") {
                (path, "??".to_owned())
            } else {
                let fields = if row.starts_with("u ") { 11 } else { 9 };
                (
                    row.splitn(fields, ' ').nth(fields - 1).ok_or_else(invalid)?,
                    row.get(2..4).ok_or_else(invalid)?.replace('.', " "),
                )
            };
            if !files::valid(name) {
                continue;
            }
            if !base_diff::allowed(name) {
                s.protected.push(name.to_owned());
            }
            s.changes.insert(name.to_owned(), code);
            if s.changes.len() > 20000 {
                return Err(Failure::invalid("Too many changes to list. Check Git in the terminal."));
            }
        }
    }
    let refs = run(read(root), &["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"], LIMIT).await?;
    s.branches = String::from_utf8_lossy(&refs)
        .lines()
        .filter(|name| crate::publish::base_branch(name).is_some())
        .map(str::to_owned)
        .collect();
    let remotes = run(read(root), &["remote"], LIMIT).await?;
    s.remote = String::from_utf8_lossy(&remotes).lines().any(|name| name == "origin");
    // A branch pushed from here has no upstream set. Pull and Push use origin's branch of the same name, so count from it.
    if s.upstream.is_none() && s.remote && !s.unborn && s.branch != "(detached)" {
        let range = format!("HEAD...{}", tracking(&s.branch));
        if let Ok(counts) = run(read(root), &["rev-list", "--left-right", "--count", &range, "--"], LIMIT).await {
            let counts = String::from_utf8_lossy(&counts);
            let (ahead, behind) = counts.trim().split_once('\t').ok_or_else(invalid)?;
            s.ahead = ahead.parse().map_err(|_| invalid())?;
            s.behind = behind.parse().map_err(|_| invalid())?;
            s.upstream = Some(format!("origin/{}", s.branch));
        }
    }
    Ok(s)
}

async fn branch(root: &Path, name: &str) -> Result<(), Failure> {
    if name == "(detached)" || name.starts_with('+') || crate::publish::base_branch(name).is_none() {
        return Err(Failure::invalid("Choose a valid branch name."));
    }
    run(read(root), &["check-ref-format", &format!("refs/heads/{name}")], 0).await?;
    Ok(())
}

fn selected<'a>(root: &Path, s: &'a Status, path: &str) -> Result<&'a str, Failure> {
    let code = s.changes.get(path).ok_or_else(invalid)?;
    if !files::valid(path) {
        return Err(invalid());
    }
    let target = root.join(path);
    if target.try_exists().map_err(|_| invalid())? || target.is_symlink() {
        base_diff::regular(root, path).map_err(|_| invalid())?;
    } else if !code.contains('D') {
        return Err(invalid());
    }
    Ok(code)
}

async fn diff(root: &Path, s: &Status, path: &str, reveal: bool) -> Result<String, Failure> {
    if !reveal && !base_diff::allowed(path) {
        return Err(Failure::new("protected", "This file may contain secrets."));
    }
    let code = selected(root, s, path)?;
    if code == "??" || s.unborn {
        let bytes = base_diff::read_bounded(root, path, LIMIT)?;
        if bytes.contains(&0) {
            return Err(Failure::invalid("This is a binary file."));
        }
        let text = std::str::from_utf8(&bytes).map_err(|_| Failure::invalid("This file isn’t UTF-8 text."))?;
        return Ok(format!("+++ {path}\n+{}", text.replace('\n', "\n+").trim_end_matches("\n+")));
    }
    let output = run(
        read(root),
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-renames",
            "HEAD",
            "--",
            path,
        ],
        LIMIT,
    )
    .await
    .map_err(|_| Failure::invalid("This diff is too large or could not be read."))?;
    String::from_utf8(output).map_err(|_| Failure::invalid("This diff isn’t UTF-8 text."))
}

// Use the person's author identity and transport, without inheriting Git directory overrides or interactive prompts.
pub(crate) fn writer(root: &Path) -> Command {
    let mut cmd = person(root);
    cmd.args(["--git-dir=.git", "--work-tree=."]);
    cmd
}

/// The same outside a repository, where there is none yet to name (a clone).
pub(crate) fn person(root: &Path) -> Command {
    let mut cmd = Command::new(if cfg!(windows) { "git.exe" } else { "/usr/bin/git" });
    cmd.current_dir(root)
        .env_clear()
        .env("GIT_ALLOW_PROTOCOL", "https:ssh")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_ASKPASS", "false")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
        .args([
            "--literal-pathspecs",
            "-c",
            "credential.interactive=false",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "maintenance.auto=false",
            "-c",
            "submodule.recurse=false",
            "-c",
            "branch.autoSetupMerge=false",
            "-c",
            "push.autoSetupRemote=false",
            "-c",
            "push.followTags=false",
            "-c",
            "fetch.prune=false",
            "-c",
            "merge.autoStash=false",
            "-c",
            "pull.autoStash=false",
        ]);
    for key in ["HOME", "PATH", "SSH_AUTH_SOCK", "SystemRoot", "USERPROFILE"] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    #[cfg(test)]
    cmd.args([
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=.git/hooks",
    ])
    .env("GIT_CONFIG_GLOBAL", if cfg!(windows) { "NUL" } else { "/dev/null" })
    .env("GIT_ALLOW_PROTOCOL", "file");
    cmd
}

async fn commit(root: &Path, s: &Status, paths: &[String], message: &str) -> Result<(), Failure> {
    let message = message.trim();
    if message.is_empty() || message.contains('\0') || message.len() > 8192 || paths.is_empty() || paths.len() > 200 {
        return Err(invalid());
    }
    let mut new = vec![];
    for path in paths {
        if selected(root, s, path)? == "??" {
            new.push(path);
        }
    }
    if !new.is_empty() {
        let mut cmd = writer(root);
        cmd.args(["add", "--intent-to-add", "--"]).args(new);
        run(cmd, &[], LIMIT).await.map_err(|_| commit_problem(&[]))?;
    }
    // Commit the current file contents, including deletions. Other staged entries stay in the index.
    let mut cmd = writer(root);
    cmd.args(["commit", "--only", "-m", message, "--"]).args(paths);
    // A project's hooks run its linter or its tests: longer than a fetch, and what they say is why it failed.
    said(cmd, Duration::from_secs(300), commit_problem).await
}

/// The person's changes to the files a commit failed on, for a new lane's copy to start with. The folder is only read.
/// Files that may hold secrets stay here, and so does one too large for the engine to put in a copy.
pub(crate) async fn changes_for_agent(root: &Path, paths: &[String]) -> Result<Vec<u8>, Failure> {
    let _guard = WRITER.lock().await;
    let current = status(root).await?;
    if paths.is_empty() || paths.len() > 200 || current.unborn {
        return Err(changes_moved());
    }
    for path in paths {
        if !base_diff::allowed(path) {
            return Err(Failure::new(
                "protected",
                "An agent doesn’t get files that may hold secrets. Leave them out, then ask again.",
            ));
        }
        selected(root, &current, path).map_err(|_| changes_moved())?;
        if std::fs::symlink_metadata(root.join(path)).is_ok_and(|file| file.len() > 8 * 1024 * 1024) {
            return Err(Failure::new("tooLarge", "One of these files is too large for an agent’s copy."));
        }
    }
    let patch = crate::workspaces::chosen_patch(root, paths).await.map_err(|_| changes_moved())?;
    if patch.is_empty() {
        return Err(changes_moved());
    }
    Ok(patch)
}

pub(crate) fn changes_moved() -> Failure {
    Failure::new(
        "changesMoved",
        "Your files changed since the commit failed, so no agent started. Check them in the Git panel, then ask again.",
    )
}

/// Why a commit failed, with the end of what git and the project's hooks said: without colours or anything that looks
/// like a secret, at most 40 lines of 400 characters. Shown as text, never run or opened.
pub(crate) fn commit_problem(stderr: &[u8]) -> Failure {
    let text = redact(&plain(&String::from_utf8_lossy(stderr)));
    let mut lines: Vec<String> = text
        .lines()
        .rev()
        .map(|line| {
            line.replace('\t', "    ")
                .chars()
                .filter(|c| !c.is_control())
                .take(400)
                .collect::<String>()
        })
        .filter(|line| !line.trim().is_empty())
        .take(40)
        .collect();
    lines.reverse();
    let mut failure = Failure::new(
        "commitFailed",
        if lines.is_empty() {
            "Git couldn’t commit these files. Check the changes, hooks and author details in the terminal."
        } else {
            "Git couldn’t commit these files. Nothing was committed."
        },
    );
    failure.lines = lines;
    failure
}

/// What git last knew of origin's branch. Fetching by address doesn't move it unless it's named.
fn tracking(branch: &str) -> String {
    format!("refs/remotes/origin/{branch}")
}

/// Asks origin where the branch is, so ahead and behind are true now. A branch origin doesn't have is no problem.
async fn fetch(root: &Path, name: &str) -> Result<(), Failure> {
    branch(root, name).await?;
    let url = crate::start_point::origin(root).await?;
    let mut cmd = writer(root);
    cmd.args([
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        "--no-write-fetch-head",
        "--",
    ])
    .args([url, format!("+refs/heads/{name}:{}", tracking(name))]);
    match remote(cmd, fetch_problem).await {
        Err(problem) if problem.reason == "notOnOrigin" => Ok(()),
        result => result,
    }
}

fn fetch_problem(stderr: &[u8]) -> Failure {
    if String::from_utf8_lossy(stderr).contains("couldn't find remote ref") {
        Failure::new("notOnOrigin", "This branch isn’t on origin.")
    } else {
        Failure::new("fetchFailed", "Couldn’t reach origin. The counts are from the last time Git did.")
    }
}

async fn transfer(root: &Path, origin: &Path, name: &str, push: bool) -> Result<(), Failure> {
    branch(root, name).await?;
    let url = crate::start_point::origin(origin).await?;
    let reference = format!("refs/heads/{name}");
    let mut cmd = writer(root);
    if root != origin {
        cmd.args(["-c", "core.hooksPath=/dev/null"]);
    }
    if push {
        cmd.args([
            "push",
            "--no-follow-tags",
            "--recurse-submodules=no",
            "--",
            &url,
            &format!("{reference}:{reference}"),
        ]);
    } else {
        cmd.args([
            "pull",
            "--ff-only",
            "--no-rebase",
            "--no-autostash",
            "--no-tags",
            "--no-recurse-submodules",
            "--",
            &url,
            &format!("+{reference}:{}", tracking(name)),
        ]);
    }
    if push {
        let pushed = run(read(root), &["rev-parse", "--verify", &reference], LIMIT).await?;
        run(cmd, &[], LIMIT)
            .await
            .map_err(|_| Failure::new("pushFailed", "Push failed. Check access and whether the remote is ahead."))?;
        // Origin has it. A record that couldn't follow is put right by the next refresh.
        let mut cmd = writer(root);
        cmd.args(["update-ref", &tracking(name), String::from_utf8_lossy(&pushed).trim()]);
        let _ = run(cmd, &[], LIMIT).await;
        return Ok(());
    }
    remote(cmd, pull_problem).await
}

fn pull_problem(stderr: &[u8]) -> Failure {
    let text = String::from_utf8_lossy(stderr);
    if text.contains("would be overwritten")
        || text.contains("Not possible to fast-forward")
        || text.contains("unmerged files")
        || text.contains("CONFLICT")
    {
        Failure::new(
            "baseConflict",
            "The latest base conflicts with local work. Resolve the conflict in the terminal before trying again.",
        )
    } else {
        Failure::new("pullFailed", "Couldn’t fast-forward. Check the branch and access to origin.")
    }
}

// Inspect a bounded diagnostic locally. No remote text, URLs or paths reach the renderer.
async fn remote(mut cmd: Command, problem: fn(&[u8]) -> Failure) -> Result<(), Failure> {
    cmd.env("LC_ALL", "C");
    said(cmd, Duration::from_secs(30), problem).await
}

/// Runs git, and reads why it failed from what it said.
pub(crate) async fn said(mut cmd: Command, most: Duration, problem: fn(&[u8]) -> Failure) -> Result<(), Failure> {
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    let failed = || problem(&[]);
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    let mut child = tokio::process::Command::from(cmd)
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| failed())?;
    tokio::time::timeout(most, async {
        let mut bytes = Vec::new();
        child
            .stderr
            .take()
            .ok_or_else(failed)?
            .take(LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| failed())?;
        if bytes.len() > LIMIT {
            return Err(failed());
        }
        if !child.wait().await.map_err(|_| failed())?.success() {
            return Err(problem(&bytes));
        }
        Ok(())
    })
    .await
    .map_err(|_| Failure::new("pullTimeout", "Git took too long. Refresh to check the branch."))?
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Status,
    Diff { path: String, reveal: bool },
    Commit { paths: Vec<String>, message: String },
    Switch { name: String, create: bool },
    Fetch,
    Pull,
    Push,
    Sync { lane: Uuid, base: String },
}

#[tauri::command]
pub async fn git_panel(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<Terminals>>,
    project: Uuid,
    expected: Option<String>,
    action: Action,
) -> Result<Value, Failure> {
    let _guard = WRITER.lock().await;
    let root = files::root(&state, &terminals, project, None).await?;
    let current = status(&root).await?;
    if matches!(action, Action::Status) {
        return Ok(json!(current));
    }
    if expected.as_deref() != Some(&current.branch) {
        return Err(invalid());
    }
    match action {
        Action::Status => unreachable!(),
        Action::Diff { path, reveal } => return Ok(json!(diff(&root, &current, &path, reveal).await?)),
        Action::Commit { paths, message } => commit(&root, &current, &paths, &message).await?,
        Action::Switch { name, create } => {
            branch(&root, &name).await?;
            if !create && !current.branches.contains(&name) {
                return Err(invalid());
            }
            let mut cmd = writer(&root);
            cmd.args(["switch", "--no-guess", "--no-overwrite-ignore"]);
            if create {
                cmd.args(["--no-track", "-c"]);
            }
            cmd.arg(name);
            run(cmd, &[], LIMIT)
                .await
                .map_err(|_| Failure::invalid("Couldn’t switch branches. Check the name and your local changes."))?;
        }
        Action::Fetch => fetch(&root, &current.branch).await?,
        Action::Pull => transfer(&root, &root, &current.branch, false).await?,
        Action::Push => transfer(&root, &root, &current.branch, true).await?,
        Action::Sync { lane, base } => {
            let copy = files::root(&state, &terminals, project, Some(lane)).await?;
            let session = state.engine.session().await?;
            // Only for an engine without `syncBaseV1`: this pull doesn't move the lane's recorded start (sync_base.rs does).
            if session.features.sync_base == Availability::Available {
                return Err(Failure::invalid("Get the latest base in Review or the Git panel."));
            }
            session.rewind(lane, 0, true).await?;
            transfer(&copy, &root, &base, false).await?;
        }
    }
    Ok(Value::Null)
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::base_diff::tests::Repo;

    #[cfg(unix)]
    #[tokio::test]
    async fn a_failed_hook_says_why_without_colours_or_secrets_and_commits_nothing() {
        use std::os::unix::fs::PermissionsExt;
        let repo = Repo::new();
        repo.write("file", b"changed\n");
        let hooks = repo.0.join(".git/hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        let hook = hooks.join("pre-commit");
        std::fs::write(
            &hook,
            "#!/bin/sh\nfor n in $(seq 60); do echo \"line $n\"; done\nprintf '\\033[31mfile:1 no tabs\\033[0m\\n'\necho API_TOKEN=abcdefghijklmnop1234 >&2\nexit 1\n",
        )
        .unwrap();
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        let current = status(&repo.0).await.unwrap();
        let failure = commit(&repo.0, &current, &["file".into()], "Try").await.unwrap_err();
        assert_eq!(failure.reason, "commitFailed");
        assert_eq!(failure.lines.len(), 40);
        assert_eq!(failure.lines[38], "file:1 no tabs");
        assert!(failure.lines[39].starts_with("API_TOKEN=") && !failure.lines[39].contains("abcdefgh"));
        assert!(status(&repo.0).await.unwrap().changes.contains_key("file"));
        assert!(commit_problem(&[]).lines.is_empty());
    }

    #[tokio::test]
    async fn commits_literal_files_without_including_unrelated_staged_changes() {
        let repo = Repo::new();
        repo.write("file", b"other\n");
        repo.git(&["add", "file"]);
        repo.write("-new[2]", b"added\n");
        repo.write("-new2", b"leave\n");
        let current = status(&repo.0).await.unwrap();
        assert_eq!(current.branch, "topic");
        assert!(diff(&repo.0, &current, "-new[2]", false).await.unwrap().contains("+added"));
        assert!(commit(&repo.0, &current, &[".".into()], "Bad").await.is_err());
        commit(&repo.0, &current, &["-new[2]".into()], "Add one file").await.unwrap();
        let after = status(&repo.0).await.unwrap();
        assert_eq!(after.changes["file"], "M ");
        assert_eq!(after.changes["-new2"], "??");
        assert!(!after.changes.contains_key("-new[2]"));
    }

    #[tokio::test]
    async fn the_changes_for_an_agent_are_the_chosen_files_alone_and_the_folder_stays_as_it_is() {
        let repo = Repo::new();
        repo.write("file", b"changed\n");
        repo.write("other", b"mine\n");
        repo.write("--output=x", b"named like an option\n");
        repo.write(".env.local", b"KEY=1\n");
        let hook = repo.0.join(".git/hooks/pre-commit");
        std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
        std::fs::write(hook, "#!/bin/sh\ntouch ran\n").unwrap();
        repo.git(&["add", "other"]);
        let index = std::fs::read(repo.0.join(".git/index")).unwrap();
        let patch = changes_for_agent(&repo.0, &["file".into(), "--output=x".into()]).await.unwrap();
        let patch = String::from_utf8(patch).unwrap();
        assert!(patch.contains("+changed") && patch.contains("+named like an option"));
        assert!(!patch.contains("mine") && !patch.contains("KEY"));
        assert_eq!(std::fs::read(repo.0.join(".git/index")).unwrap(), index);
        assert!(!repo.0.join("ran").exists() && !repo.0.join("x").exists());
        for (paths, reason) in [
            (vec![".env.local"], "protected"),
            (vec!["."], "protected"),
            (vec!["../outside"], "protected"),
            (vec!["missing"], "changesMoved"),
            (vec![], "changesMoved"),
        ] {
            let paths: Vec<String> = paths.into_iter().map(str::to_owned).collect();
            assert_eq!(changes_for_agent(&repo.0, &paths).await.unwrap_err().reason, reason, "{paths:?}");
        }
        repo.git(&["checkout", "-q", "HEAD", "--", "file"]);
        assert_eq!(
            changes_for_agent(&repo.0, &["file".into()]).await.unwrap_err().reason,
            "changesMoved"
        );
    }

    #[tokio::test]
    async fn rejects_refspecs_and_blocks_unrevealed_secrets() {
        let repo = Repo::new();
        for bad in ["", "--help", "a:b", "+topic", "HEAD", "a..b", "@{-1}", "a b"] {
            assert!(branch(&repo.0, bad).await.is_err());
        }
        branch(&repo.0, "feature/test").await.unwrap();
        repo.write("test.key", b"example");
        let current = status(&repo.0).await.unwrap();
        assert!(diff(&repo.0, &current, "test.key", false).await.is_err());
        assert!(diff(&repo.0, &current, "test.key", true).await.is_ok());
    }

    #[tokio::test]
    async fn the_window_learns_that_origin_exists_but_not_where_it_is() {
        let repo = Repo::new();
        assert!(!status(&repo.0).await.unwrap().remote);
        repo.git(&["remote", "add", "fork", "https://example.invalid/fork.git"]);
        assert!(!status(&repo.0).await.unwrap().remote, "Pull and Push only use origin");
        repo.git(&["remote", "add", "origin", "https://example.invalid/private.git"]);
        let sent = serde_json::to_string(&status(&repo.0).await.unwrap()).unwrap();
        assert!(sent.contains("\"remote\":true") && !sent.contains("example.invalid"));
    }

    /// `origin` is an https address, as people have it, that git reads from a bare repository on this computer.
    fn with_origin(repo: &Repo) {
        let path = dunce::simplified(&repo.0).join(".git").join("origin.git");
        let path = path.to_str().unwrap();
        repo.git(&["init", "-q", "--bare", path]);
        repo.git(&["remote", "add", "origin", "https://example.invalid/private.git"]);
        let address = if cfg!(windows) {
            format!("file:///{}", path.replace('\\', "/"))
        } else {
            format!("file://{path}")
        };
        repo.git(&["config", &format!("url.{address}.insteadOf"), "https://example.invalid/private.git"]);
    }

    fn counts(s: &Status) -> (Option<&str>, usize, usize) {
        (s.upstream.as_deref(), s.ahead, s.behind)
    }

    #[tokio::test]
    async fn the_counts_follow_a_push_a_pull_and_what_others_pushed() {
        let repo = Repo::new();
        with_origin(&repo);
        fetch(&repo.0, "topic").await.unwrap();
        assert_eq!(counts(&status(&repo.0).await.unwrap()), (None, 0, 0), "never pushed");

        transfer(&repo.0, &repo.0, "topic", true).await.unwrap();
        assert_eq!(counts(&status(&repo.0).await.unwrap()), (Some("origin/topic"), 0, 0));
        repo.git(&["commit", "-q", "--allow-empty", "-m", "Mine"]);
        assert_eq!(counts(&status(&repo.0).await.unwrap()), (Some("origin/topic"), 1, 0));
        transfer(&repo.0, &repo.0, "topic", true).await.unwrap();

        // Someone else's commit reaches origin: only asking origin tells.
        repo.git(&["commit", "-q", "--allow-empty", "-m", "Theirs"]);
        let mut theirs = writer(&repo.0);
        theirs.args(["push", "-q", "https://example.invalid/private.git", "topic"]);
        run(theirs, &[], LIMIT).await.unwrap();
        repo.git(&["reset", "-q", "--hard", "HEAD~1"]);
        // Some versions of git note a push made here as where origin's branch is; someone else's push says nothing here.
        repo.git(&["update-ref", "refs/remotes/origin/topic", "HEAD"]);
        assert_eq!(counts(&status(&repo.0).await.unwrap()), (Some("origin/topic"), 0, 0));
        fetch(&repo.0, "topic").await.unwrap();
        assert_eq!(counts(&status(&repo.0).await.unwrap()), (Some("origin/topic"), 0, 1));
        transfer(&repo.0, &repo.0, "topic", false).await.unwrap();
        assert_eq!(counts(&status(&repo.0).await.unwrap()), (Some("origin/topic"), 0, 0));
    }

    #[test]
    fn transport_errors_distinguish_conflicts_without_showing_output() {
        assert_eq!(
            pull_problem(b"error: Your local changes to the following files would be overwritten by merge:").reason,
            "baseConflict"
        );
        assert_eq!(
            pull_problem(b"fatal: Not possible to fast-forward, aborting.").reason,
            "baseConflict"
        );
        assert_eq!(pull_problem(b"fatal: unable to access origin").reason, "pullFailed");
        assert_eq!(fetch_problem(b"fatal: unable to access origin").reason, "fetchFailed");
    }

    #[tokio::test]
    async fn changed_and_deleted_paths_show_the_net_change_and_cannot_name_directories() {
        let repo = Repo::new();
        repo.write("file", b"edited\n");
        std::fs::remove_file(repo.0.join("removed")).unwrap();
        let s = status(&repo.0).await.unwrap();
        assert!(diff(&repo.0, &s, "file", false).await.unwrap().contains("+edited"));
        assert!(diff(&repo.0, &s, "removed", false).await.unwrap().contains("-remove me"));
        assert!(diff(&repo.0, &s, ".", true).await.is_err());
        assert!(commit(&repo.0, &s, &["file".into()], " ").await.is_err());
        commit(&repo.0, &s, &["removed".into()], "Remove the obsolete file").await.unwrap();
        assert_eq!(status(&repo.0).await.unwrap().changes.len(), 1);
    }
}
