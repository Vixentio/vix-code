//! Resolve the person's choice in the registered project. Only the sidecar owns a writable copy.
//! A fetch belongs inside that copy, before setup and before the first checkpoint.
use crate::{
    base_diff::{git, run},
    commands::AppState,
    failure::Failure,
    forge::{self, Repository},
    publish::pull_request_url,
    pull_request::{gh_run, read},
    pull_status,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::State;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum StartPoint {
    Default,
    Branch {
        reference: String,
    },
    Pull {
        number: u64,
        oid: String,
    },
    /// A cloud result's change taken to this computer (`cloud_change.rs`): its commit, and its files over it.
    Change {
        change: Uuid,
    },
}

fn bad_ref() -> Failure {
    Failure::invalid("Choose an existing branch in this project.")
}

fn no_origin() -> Failure {
    Failure::new(
        "originUnavailable",
        "Couldn’t read the default branch from origin. Check the remote and your connection.",
    )
}

/// There is nothing to read a branch, an issue or a pull request from.
fn no_remote() -> Failure {
    Failure::new(
        "originUnavailable",
        "This project has no remote named origin. Add one to use its branches, issues and pull requests here.",
    )
}

fn bad_pull() -> Failure {
    Failure::invalid("Enter a GitHub pull request number or link for this project.")
}

pub(crate) async fn project_root(state: &AppState, id: Uuid) -> Result<PathBuf, Failure> {
    state
        .projects
        .get(id)
        .await
        .map(|p| p.root)
        .ok_or_else(|| Failure::new("projectMissing", "That project isn’t in Vix Code any more."))
}

fn branch_name(reference: &str) -> Option<&str> {
    let name = if let Some(local) = reference.strip_prefix("refs/heads/") {
        local
    } else {
        reference.strip_prefix("refs/remotes/")?.split_once('/')?.1
    };
    (!name.is_empty() && name != "HEAD" && !name.starts_with('-') && reference.len() <= 1024 && !reference.contains(char::is_control))
        .then_some(name)
}

async fn validate(root: &Path, reference: &str) -> Result<(), Failure> {
    branch_name(reference).ok_or_else(bad_ref)?;
    run(git(root), &["check-ref-format", reference], 0).await.map_err(|_| bad_ref())?;
    Ok(())
}

async fn branches(root: &Path) -> Result<Vec<String>, Failure> {
    let data = run(
        git(root),
        &["for-each-ref", "--format=%(refname)%09%(symref)", "refs/heads/", "refs/remotes/"],
        4 * 1024 * 1024,
    )
    .await
    .map_err(|_| Failure::new("branchesUnavailable", "Couldn’t list branches for this project."))?;
    Ok(data
        .split(|b| *b == b'\n')
        .filter_map(|line| std::str::from_utf8(line).ok()?.strip_suffix('\t'))
        .filter(|reference| branch_name(reference).is_some())
        .map(str::to_owned)
        .collect())
}

#[tauri::command]
pub(crate) async fn project_branches(state: State<'_, AppState>, project: Uuid) -> Result<Vec<String>, Failure> {
    branches(&project_root(&state, project).await?).await
}

fn valid_oid(oid: &str) -> bool {
    matches!(oid.len(), 40 | 64) && oid.bytes().all(|b| b.is_ascii_hexdigit())
}

async fn default_base(root: &Path, data: &[u8]) -> Result<Value, Failure> {
    let text = std::str::from_utf8(data).map_err(|_| no_origin())?;
    let mut lines = text.lines().filter_map(|line| line.strip_suffix("\tHEAD"));
    let reference = lines
        .next()
        .and_then(|line| line.strip_prefix("ref: "))
        .filter(|s| s.starts_with("refs/heads/"))
        .ok_or_else(no_origin)?;
    validate(root, reference).await?;
    let oid = lines.next().filter(|s| valid_oid(s)).ok_or_else(no_origin)?;
    Ok(json!({"ref":reference,"branch":branch_name(reference),"fetch":true,"oid":oid}))
}

// Read exactly one URL, without expanding includes or taking a URL from the renderer. Not checked yet: it may name a
// person or carry a password, so it's never shown, kept or put on a command line.
pub(crate) async fn origin_text(root: &Path) -> Result<String, Failure> {
    let bytes = run(
        git(root),
        &["config", "--local", "--no-includes", "--get-all", "remote.origin.url"],
        2048,
    )
    .await
    .map_err(|_| no_remote())?;
    let url = std::str::from_utf8(&bytes).map_err(|_| no_origin())?;
    url.strip_suffix('\n').map(str::to_owned).ok_or_else(no_origin)
}

pub(crate) async fn origin(root: &Path) -> Result<String, Failure> {
    let url = origin_text(root).await?;
    if !safe_address(&url) {
        return Err(no_origin());
    }
    Ok(url)
}

/// A git address that may go on a command line: https or ssh, a host and a path, and never a credential.
pub(crate) fn safe_address(url: &str) -> bool {
    if url.contains(char::is_whitespace) || url.contains(char::is_control) || url.contains(['?', '#', '\\']) {
        return false;
    }
    // Never put credentials on the process command line. Accept conventional Git SSH shorthand as well.
    let normalized = match url.strip_prefix("git@").and_then(|tail| tail.split_once(':')) {
        Some((host, path)) => format!("ssh://git@{host}/{path}"),
        None => url.to_owned(),
    };
    url::Url::parse(&normalized).is_ok_and(|parsed| {
        matches!(parsed.scheme(), "https" | "ssh")
            && parsed.host_str().is_some_and(|host| !host.starts_with('-'))
            && parsed.password().is_none()
            && (parsed.username().is_empty() || parsed.scheme() == "ssh" && parsed.username() == "git")
            && !parsed.path().trim_matches('/').is_empty()
    })
}

async fn latest(root: &Path) -> Result<Value, Failure> {
    let url = origin(root).await?;
    // Keep project-local helpers, upload commands and SSH overrides out of discovery.
    let mut cmd = std::process::Command::new(if cfg!(windows) { "git.exe" } else { "/usr/bin/git" });
    cmd.current_dir(if cfg!(windows) { std::env::temp_dir() } else { PathBuf::from("/") })
        .env_clear()
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ALLOW_PROTOCOL", "https:ssh")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .args(["-c", "core.hooksPath=/dev/null", "-c", "credential.interactive=false"]);
    for key in ["HOME", "PATH", "SSH_AUTH_SOCK", "SystemRoot", "USERPROFILE"] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    let data = run(cmd, &["ls-remote", "--symref", "--", &url, "HEAD"], 4096)
        .await
        .map_err(|_| no_origin())?;
    default_base(root, &data).await
}

fn pull_number(repo: &Repository, input: &str) -> Result<u64, Failure> {
    let raw = input.trim().trim_end_matches('/');
    let number = raw
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .trim_start_matches('#')
        .parse::<u64>()
        .map_err(|_| bad_pull())?;
    let canonical = repo.pull(number);
    pull_request_url(&canonical).map_err(|_| bad_pull())?;
    if !raw.eq_ignore_ascii_case(&canonical) && raw != number.to_string() && raw != format!("#{number}") {
        return Err(bad_pull());
    }
    Ok(number)
}

#[derive(Serialize)]
pub(crate) struct Pull {
    title: String,
    number: u64,
    oid: String,
    branch: String,
}

impl Pull {
    fn base(&self, number: u64, oid: &str) -> Result<Value, Failure> {
        if self.number != number || self.oid != oid {
            return Err(Failure::new(
                "pullChanged",
                "The pull request changed. Choose it again to use its latest commit.",
            ));
        }
        // GitHub exposes the head through the base repository even for a fork.
        Ok(json!({"ref":format!("refs/pull/{number}/head"),"branch":self.branch,"fetch":true,"oid":self.oid}))
    }
}

async fn parse_pull(root: &Path, url: &str, bytes: &[u8]) -> Result<Pull, Failure> {
    let pr: Value = serde_json::from_slice(bytes).map_err(|_| bad_pull())?;
    if !pr["url"].as_str().is_some_and(|s| s.eq_ignore_ascii_case(url)) || !pr["headRepository"].is_object() {
        return Err(bad_pull());
    }
    let branch = pr["headRefName"].as_str().ok_or_else(bad_pull)?;
    validate(root, &format!("refs/heads/{branch}")).await?;
    let number = url.rsplit('/').next().and_then(|s| s.parse().ok()).ok_or_else(bad_pull)?;
    let oid = pr["headRefOid"].as_str().filter(|s| valid_oid(s)).ok_or_else(bad_pull)?;
    let title = pr["title"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 2048 && !s.contains(char::is_control))
        .ok_or_else(bad_pull)?;
    Ok(Pull {
        title: title.to_owned(),
        number,
        branch: branch.to_owned(),
        oid: oid.to_owned(),
    })
}

async fn pull(root: &Path, input: &str) -> Result<Pull, Failure> {
    if input.len() > 512 {
        return Err(bad_pull());
    }
    let gh = || pull_status::gh().map_err(|_| Failure::new("ghUnavailable", "Install GitHub CLI to look up pull requests."));
    let repo = forge::github(&gh, root, || {
        Failure::invalid("This project needs a GitHub origin to start from a pull request.")
    })
    .await?;
    let number = pull_number(&repo, input)?;
    let args = [
        "pr",
        "view",
        &number.to_string(),
        "--repo",
        &repo.argument(),
        "--json",
        "headRefName,headRepository,headRefOid,title,url",
    ];
    let args = args.map(String::from).to_vec();
    let (data, _) = gh_run(&gh, &repo.host, args, read(15)).await.map_err(|_| {
        Failure::new(
            "pullUnavailable",
            "Couldn’t read that pull request. Check its number and your GitHub CLI access.",
        )
    })?;
    parse_pull(root, &repo.pull(number), &data).await
}

#[tauri::command]
pub(crate) async fn project_pull(state: State<'_, AppState>, project: Uuid, input: String) -> Result<Pull, Failure> {
    pull(&project_root(&state, project).await?, &input).await
}

pub(crate) async fn resolve(root: &Path, choice: StartPoint) -> Result<Value, Failure> {
    match choice {
        StartPoint::Default => latest(root).await,
        // Its commit is in Rust's own record of the change, never the window's (`cloud_change::ready`).
        StartPoint::Change { .. } => Err(Failure::invalid("A cloud result starts with its change.")),
        StartPoint::Pull { number, oid } => pull(root, &number.to_string()).await?.base(number, &oid),
        StartPoint::Branch { reference } => {
            validate(root, &reference).await?;
            let bytes = run(git(root), &["show-ref", "--verify", "--hash", &reference], 128)
                .await
                .map_err(|_| bad_ref())?;
            let oid = std::str::from_utf8(&bytes).map_err(|_| bad_ref())?.trim_end();
            if !valid_oid(oid) {
                return Err(bad_ref());
            }
            Ok(json!({"ref":reference,"branch":branch_name(&reference),"oid":oid,"fetch":false}))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use uuid::Uuid;
    struct Repo(PathBuf);
    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    impl Repo {
        fn new() -> Self {
            let repo = Self(std::env::temp_dir().join(Uuid::new_v4().to_string()));
            fs::create_dir(&repo.0).unwrap();
            repo.git(&["init", "-q", "-b", "trunk"]);
            repo.git(&["commit", "--allow-empty", "-qm", "Base"]);
            repo
        }
        fn git(&self, args: &[&str]) {
            assert!(git(&self.0)
                .args(["-c", "user.name=Test", "-c", "user.email=test@example.invalid"])
                .args(args)
                .status()
                .unwrap()
                .success());
        }
    }

    #[test]
    fn alternate_starts_require_a_distinct_capability_and_take_no_paths() {
        use crate::features::{Availability, Features};
        let old = Features::from_hello(&json!({"capabilities":["laneBaseV1"]}), false);
        assert_eq!(old.base_ref, Availability::Engine);
        let current = Features::from_hello(&json!({"capabilities":["baseRefV1"]}), false);
        assert_eq!(current.base_ref, Availability::Available);
        assert!(serde_json::from_value::<StartPoint>(json!({"kind":"branch","reference":"refs/heads/a","path":"/"})).is_err());
    }

    #[tokio::test]
    async fn refuses_untrusted_transports_and_embedded_credentials() {
        let repo = Repo::new();
        for url in [
            "ext::helper",
            "file:///tmp",
            "https://person@example.invalid/project",
            "ssh://-o/job",
            "git@host:project?option",
        ] {
            repo.git(&["config", "remote.origin.url", url]);
            assert!(origin(&repo.0).await.is_err(), "{url}");
        }
        for url in [
            "https://github.com/org/project.git",
            "git@github.com:org/project.git",
            "ssh://git@github.com/org/project",
        ] {
            repo.git(&["config", "remote.origin.url", url]);
            assert_eq!(origin(&repo.0).await.unwrap(), url);
        }
    }

    #[tokio::test]
    async fn resolves_exact_local_and_remote_refs_without_moving_head() {
        let repo = Repo::new();
        repo.git(&["branch", "fix/one"]);
        repo.git(&["update-ref", "refs/remotes/origin/topic", "HEAD"]);
        repo.git(&["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/topic"]);
        let root = &repo.0;
        assert_eq!(
            branches(root).await.unwrap(),
            ["refs/heads/fix/one", "refs/heads/trunk", "refs/remotes/origin/topic"]
        );
        for reference in ["refs/heads/fix/one", "refs/remotes/origin/topic"] {
            let base = resolve(
                root,
                StartPoint::Branch {
                    reference: reference.into(),
                },
            )
            .await
            .unwrap();
            assert_eq!(base["ref"], reference);
            assert_eq!(base["oid"].as_str().unwrap().len(), 40);
        }
        for name in [
            "-b",
            "@{-1}",
            "refs/heads/a..b",
            "refs/tags/test",
            "refs/heads/missing",
            "refs/heads/--help",
            "refs/remotes/origin/HEAD",
            "refs/heads/trunk~1",
        ] {
            assert!(
                resolve(root, StartPoint::Branch { reference: name.into() }).await.is_err(),
                "{name}"
            );
        }
        assert_eq!(
            run(git(root), &["symbolic-ref", "HEAD"], 1024).await.unwrap(),
            b"refs/heads/trunk\n"
        );
    }

    #[tokio::test]
    async fn reads_the_live_default_instead_of_assuming_main_or_using_cached_head() {
        let remote = Repo::new();
        let mut cmd = git(&remote.0);
        cmd.args(["-c", "protocol.file.allow=always"]);
        let result = run(cmd, &["ls-remote", "--symref", "--", ".", "HEAD"], 4096).await.unwrap();
        let base = default_base(&remote.0, &result).await.unwrap();
        assert_eq!(base["ref"], "refs/heads/trunk");
        assert_eq!(base["fetch"], true);
        assert!(default_base(&remote.0, b"ref: refs/tags/foo\tHEAD\n").await.is_err());
    }

    #[tokio::test]
    async fn pins_the_pull_head_and_never_uses_a_forks_url() {
        let repo = Repo::new();
        let url = "https://github.com/org/project/pull/42";
        let project = crate::forge::repository_of("git@github.com:org/project.git").unwrap();
        assert_eq!(pull_number(&project, url).unwrap(), 42);
        assert_eq!(pull_number(&project, "42").unwrap(), 42);
        for raw in ["--help", "0", "1/other", "https://github.com/org/other/pull/42"] {
            assert!(pull_number(&project, raw).is_err());
        }
        let mut fake = json!({"url":url,"headRefName":"topic/one","headRepository":{"name":"fork"},"headRefOid":"a".repeat(40),"title":"Fix the toolbar"});
        let parse = |v: &Value| serde_json::to_vec(v).unwrap();
        let pull = parse_pull(&repo.0, url, &parse(&fake)).await.unwrap();
        assert_eq!(pull.title, "Fix the toolbar");
        let base = pull.base(42, &"a".repeat(40)).unwrap();
        assert_eq!(base["ref"], "refs/pull/42/head");
        assert_eq!(base["branch"], "topic/one");
        assert!(pull.base(42, &"b".repeat(40)).is_err());
        fake["headRefName"] = json!("../main");
        assert!(parse_pull(&repo.0, url, &parse(&fake)).await.is_err());
    }
}
