//! New project: make a folder with a git repository, clone one, or open a folder that's there (and set git up in it when
//! it has none), and put a project on GitHub.
//!
//! The webview names no path. Folders come from the native dialog; Rust remembers where new projects go, and holds a
//! folder that waits for a yes under an id. What a step made is taken back when the step fails, and a file the person had
//! is never changed, but for lines added to the folder's own .gitignore. GitHub is asked through the person's own gh,
//! with arguments, and git talks to it with the person's own sign-in: Vix Code never holds a token.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::Notify;
use uuid::Uuid;

use crate::base_diff::{allowed, git, run};
use crate::commands::AppState;
use crate::failure::Failure;
use crate::forge::GITHUB;
use crate::git_panel::{commit_problem, person, said, writer};
use crate::projects::{validate_folder, Project, Projects};
use crate::pull_request::gh_run;
use crate::pull_status::{self, Output, Run};
use crate::start_point;

const PROGRESS: &str = "new-project://clone";
/// A folder's list of files, as git prints it. One that needs more isn't a project's source.
const LIST: usize = 8 * 1024 * 1024;
const LONG: Duration = Duration::from_secs(30 * 60);
const NAMES_SHOWN: usize = 12;

/// What never goes into a commit, with paths that tell whether the folder's .gitignore covers it already. A file that is
/// a secret by its name and none of these is left out by its own path.
const IGNORED: &[(&str, &[&str])] = &[
    (".DS_Store", &[".DS_Store"]),
    (".env*", &[".env", ".env.local"]),
    ("*.pem", &["a.pem"]),
    ("*.key", &["a.key"]),
    ("*.p12", &["a.p12"]),
    ("node_modules/", &["node_modules/a"]),
    ("dist/", &["dist/a"]),
    ("build/", &["build/a"]),
    ("out/", &["out/a"]),
    ("target/", &["target/a"]),
    (".next/", &[".next/a"]),
    ("coverage/", &["coverage/a"]),
    ("__pycache__/", &["__pycache__/a"]),
    (".venv/", &[".venv/a"]),
    ("DerivedData/", &["DerivedData/a"]),
];

#[derive(Default)]
pub struct NewProjects {
    /// The folder that waits for the person's yes to git. A later one takes its place.
    waiting: Mutex<Option<Waiting>>,
    clones: Mutex<HashMap<Uuid, Arc<Notify>>>,
    /// One repository at a time is made on GitHub, so a second press finds what the earlier one did.
    github: tokio::sync::Mutex<()>,
}

struct Waiting {
    id: Uuid,
    root: PathBuf,
    paths: Vec<String>,
}

/// What opening a folder came to.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Opened {
    Added {
        project: Project,
    },
    /// The folder has no git yet: what its first commit would hold, and what stays out.
    Setup {
        id: Uuid,
        name: String,
        folder: String,
        files: usize,
        bytes: u64,
        left_out: Vec<String>,
        left_out_more: usize,
    },
}

/// Where new projects go, as the sheet shows it.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Place {
    folder: String,
}

fn storage() -> Failure {
    Failure::new(
        "folderUnavailable",
        "Vix Code couldn’t write in that folder. Check that you can change it.",
    )
}

// MARK: Names and places

/// A name that is one folder on macOS, Windows and Linux.
fn folder_name(name: &str) -> Result<String, Failure> {
    let name = name.trim();
    let bad = |words: &str| Err(Failure::new("projectName", words));
    if name.is_empty() {
        return bad("Give the project a name.");
    }
    if name.chars().count() > 100 || name.len() > 200 {
        return bad("Use at most 100 characters.");
    }
    if name.chars().any(|c| c.is_control() || r#"/\:*?"<>|"#.contains(c)) {
        return bad("A name can’t have a line break or any of / \\ : * ? \" < > |.");
    }
    if name.starts_with(['.', '-']) || name.ends_with('.') {
        return bad("A name can’t start with a dot or a dash, or end with a dot.");
    }
    // Windows keeps these for devices, with any extension.
    let stem = name.split('.').next().unwrap_or_default().trim().to_ascii_lowercase();
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix)
            .is_some_and(|rest| rest.len() == 1 && rest.bytes().all(|b| (b'1'..=b'9').contains(&b)))
    };
    if matches!(stem.as_str(), "con" | "prn" | "aux" | "nul") || numbered("com") || numbered("lpt") {
        return bad("Windows keeps that name for itself. Choose another.");
    }
    Ok(name.to_owned())
}

/// The nearest repository a folder is inside. A home folder that is itself a repository (dotfiles) doesn't count, or
/// nothing under it could ever be a project.
fn inside_repository(folder: &Path, home: &Path) -> Option<PathBuf> {
    folder
        .ancestors()
        .skip(1)
        .take_while(|above| *above != home)
        .find(|above| above.join(".git").exists())
        .map(Path::to_owned)
}

fn nested(repository: &Path) -> Failure {
    let name = shown_name(repository);
    Failure::new(
        "insideRepository",
        &format!("That folder is inside another git repository, {name}. Choose a folder outside it, or open {name} itself."),
    )
}

fn shown_name(folder: &Path) -> String {
    folder
        .file_name()
        .map_or_else(|| folder.display().to_string(), |name| name.to_string_lossy().into_owned())
}

fn is_disk(folder: &Path) -> bool {
    let Some(above) = folder.parent() else { return true };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let device = |path: &Path| std::fs::metadata(path).map(|data| data.dev()).ok();
        device(folder) != device(above)
    }
    #[cfg(not(unix))]
    {
        let _ = above;
        false
    }
}

/// Whether git may be set up right in this folder.
fn may_hold(root: &Path, home: &Path) -> Result<(), Failure> {
    if home.starts_with(root) {
        return Err(Failure::new(
            "homeFolder",
            "That folder holds everything of yours, not one project. Choose the project’s own folder.",
        ));
    }
    if is_disk(root) {
        return Err(Failure::new("diskRoot", "That’s a whole disk. Choose the project’s own folder."));
    }
    inside_repository(root, home).map_or(Ok(()), |repository| Err(nested(&repository)))
}

/// Where new projects go: the folder chosen last, or one people keep code in, or Projects in the home folder.
fn usual_parent(remembered: Option<PathBuf>, home: &Path) -> PathBuf {
    remembered
        .filter(|folder| folder.is_dir())
        .or_else(|| {
            ["Developer", "Projects", "Code"]
                .iter()
                .map(|name| home.join(name))
                .find(|folder| folder.is_dir())
        })
        .unwrap_or_else(|| home.join("Projects"))
}

/// The parent, ready to take a new folder. Only the usual one is made when it isn't there.
fn ready_parent(parent: &Path, home: &Path) -> Result<PathBuf, Failure> {
    if !parent.exists() && parent.parent() == Some(home) {
        std::fs::create_dir(parent).map_err(|_| storage())?;
    }
    let parent = dunce::canonicalize(parent)
        .map_err(|_| Failure::new("folderMissing", "The folder for new projects isn’t there. Choose another."))?;
    if parent != home && parent.join(".git").exists() {
        return Err(nested(&parent));
    }
    inside_repository(&parent, home).map_or(Ok(parent), |repository| Err(nested(&repository)))
}

/// Whether something is at `folder` that a new project would write over: anything but an empty folder.
fn taken(folder: &Path) -> Result<(), Failure> {
    let free = match std::fs::symlink_metadata(folder) {
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
        Ok(data) => data.is_dir() && std::fs::read_dir(folder).is_ok_and(|mut entries| entries.next().is_none()),
    };
    if free {
        return Ok(());
    }
    let name = shown_name(folder);
    Err(Failure::new(
        "folderTaken",
        &format!("There’s already a folder called {name} there. Choose another name, or open that folder."),
    ))
}

/// Takes back a folder this step made, unless the step kept it.
struct Made {
    folder: PathBuf,
    kept: bool,
}

impl Drop for Made {
    fn drop(&mut self) {
        if !self.kept {
            clear(&self.folder);
        }
    }
}

/// Removes what Vix Code made. On Windows a helper of git's may still write for a moment after git itself was stopped.
fn clear(folder: &Path) {
    for _ in 0..20 {
        match std::fs::remove_dir_all(folder) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => std::thread::sleep(Duration::from_millis(50)),
            _ => return,
        }
    }
}

// MARK: git

fn git_failed(_: &[u8]) -> Failure {
    Failure::new("gitFailed", "Git couldn’t set up this folder. Nothing was kept.")
}

/// The person's name and address for commits, or which of the two git is missing. Never made up.
async fn identity(command: impl Fn() -> Command) -> Result<(), Failure> {
    let mut missing = Vec::new();
    for (key, example) in [("user.name", "Your Name"), ("user.email", "you@example.com")] {
        let set = run(command(), &["config", "--get", key], 4096)
            .await
            .is_ok_and(|value| !value.trim_ascii().is_empty());
        if !set {
            missing.push((key, example));
        }
    }
    if missing.is_empty() {
        return Ok(());
    }
    let names = missing.iter().map(|(key, _)| *key).collect::<Vec<_>>().join(" and ");
    let verb = if missing.len() == 1 { "isn’t" } else { "aren’t" };
    let mut failure = Failure::new(
        "gitIdentityMissing",
        &format!("Git signs each commit with your name and email, and {names} {verb} set. Run this in a terminal, then try again."),
    );
    failure.lines = missing
        .iter()
        .map(|(key, example)| format!("git config --global {key} \"{example}\""))
        .collect();
    Err(failure)
}

async fn init(folder: &Path) -> Result<(), Failure> {
    run(git(folder), &["init", "--quiet", "--initial-branch=main"], 4096)
        .await
        .map(|_| ())
        .map_err(|_| git_failed(&[]))
}

async fn commit_all(folder: &Path) -> Result<(), Failure> {
    let mut cmd = writer(folder);
    cmd.args(["commit", "--quiet", "--message=First commit"]);
    said(cmd, LONG, commit_problem).await
}

async fn add_all(folder: &Path) -> Result<(), Failure> {
    let mut cmd = writer(folder);
    // A warning for each file with Windows line ends would be all git says.
    cmd.args(["-c", "core.safecrlf=false", "add", "--all", "--", "."]);
    said(cmd, LONG, git_failed).await
}

fn write_new(path: &Path, text: &str) -> Result<(), Failure> {
    std::fs::File::options()
        .write(true)
        .create_new(true)
        .open(path)
        .and_then(|mut file| file.write_all(text.as_bytes()))
        .map_err(|_| storage())
}

fn lines(patterns: &[String]) -> String {
    patterns.iter().map(|pattern| format!("{pattern}\n")).collect()
}

// MARK: Create

/// Makes `parent/name` with a README, a .gitignore and one commit on main.
async fn create(parent: &Path, name: &str, home: &Path) -> Result<PathBuf, Failure> {
    let name = folder_name(name)?;
    let folder = ready_parent(parent, home)?.join(&name);
    taken(&folder)?;
    if !folder.exists() {
        std::fs::create_dir(&folder).map_err(|_| storage())?;
    }
    let mut made = Made {
        folder: folder.clone(),
        kept: false,
    };
    init(&folder).await?;
    identity(|| writer(&folder)).await?;
    write_new(&folder.join("README.md"), &format!("# {name}\n"))?;
    let patterns: Vec<String> = IGNORED.iter().map(|(pattern, _)| (*pattern).to_owned()).collect();
    write_new(&folder.join(".gitignore"), &lines(&patterns))?;
    add_all(&folder).await?;
    commit_all(&folder).await?;
    made.kept = true;
    Ok(folder)
}

// MARK: Open

/// What setting git up in a folder would do: the .gitignore lines it lacks, the files that go in, and what stays out.
struct Plan {
    missing: Vec<String>,
    paths: Vec<String>,
    bytes: u64,
    left_out: Vec<String>,
}

fn names(bytes: &[u8]) -> Vec<String> {
    bytes
        .split(|b| *b == 0)
        .filter(|name| !name.is_empty())
        .map(|name| String::from_utf8_lossy(name).into_owned())
        .collect()
}

fn secret(path: &str) -> bool {
    // `allowed` also refuses characters a path can't have on Windows; those are no secret.
    !allowed(&path.replace(['\\', ':'], "_")) && path.len() <= 1024
}

/// One path as a .gitignore line that matches it alone.
fn exact(path: &str) -> String {
    let mut line = String::from("/");
    for c in path.chars() {
        if r"\*?[ ".contains(c) {
            line.push('\\');
        }
        line.push(c);
    }
    line
}

async fn plan(root: &Path) -> Result<Plan, Failure> {
    let too_large = |_: Failure| {
        Failure::new(
            "folderTooLarge",
            "Git couldn’t list this folder. It may hold too many files to be one project.",
        )
    };
    // git answers from an empty repository elsewhere, so looking writes nothing in the person's folder.
    let look = Made {
        folder: std::env::temp_dir().join(format!("vix-code-look-{}", Uuid::new_v4())),
        kept: false,
    };
    std::fs::create_dir(&look.folder).map_err(|_| storage())?;
    init(&look.folder).await?;
    let elsewhere = format!("--git-dir={}", look.folder.join(".git").display());
    let ask = || {
        let mut cmd = person(root);
        cmd.args([elsewhere.as_str(), "--work-tree=."]);
        cmd
    };

    let probes: Vec<&str> = IGNORED.iter().flat_map(|(_, probes)| probes.iter().copied()).collect();
    let mut args = vec!["--no-literal-pathspecs", "check-ignore", "--no-index", "--"];
    args.extend(&probes);
    // It takes no literal pathspecs, and exits with 1 when none is ignored.
    let covered = run(ask(), &args, LIST).await.unwrap_or_default();
    let covered: Vec<&[u8]> = covered.split(|b| *b == b'\n').map(<[u8]>::trim_ascii_end).collect();
    let mut missing: Vec<String> = IGNORED
        .iter()
        .filter(|(_, probes)| !probes.iter().all(|probe| covered.contains(&probe.as_bytes())))
        .map(|(pattern, _)| (*pattern).to_owned())
        .collect();

    let list = |missing: Vec<String>, more: &'static [&'static str]| {
        let mut cmd = ask();
        cmd.args(["ls-files", "--others", "--exclude-standard", "-z"]).args(more);
        cmd.args(missing.iter().map(|pattern| format!("--exclude={pattern}")));
        async move { run(cmd, &[], LIST).await.map(|bytes| names(&bytes)).map_err(too_large) }
    };
    let all = list(missing.clone(), &[]).await?;
    let repositories: Vec<&str> = all.iter().filter_map(|path| path.strip_suffix('/')).take(3).collect();
    if !repositories.is_empty() {
        return Err(Failure::new(
            "holdsRepositories",
            &format!(
                "This folder has other git repositories in it ({}). Open one of those instead.",
                repositories.join(", ")
            ),
        ));
    }
    let (secrets, mut paths): (Vec<_>, Vec<_>) = all.into_iter().partition(|path| secret(path));
    if secrets.len() > 500 {
        return Err(too_large(git_failed(&[])));
    }
    missing.extend(secrets.iter().map(|path| exact(path)));
    let mut left_out = list(missing.clone(), &["--ignored", "--directory"]).await?;
    left_out.sort();
    // git names a folder and what's left out in it; the file says more. In order, a folder comes right before its files.
    let next: Vec<String> = left_out.iter().skip(1).cloned().chain([String::new()]).collect();
    let mut next = next.iter();
    left_out.retain(|path| {
        !next
            .next()
            .is_some_and(|next| path.ends_with('/') && next.starts_with(path.as_str()))
    });
    let ignore = ".gitignore".to_owned();
    if !missing.is_empty() && !paths.contains(&ignore) {
        paths.push(ignore);
    }
    paths.sort();
    let bytes = paths
        .iter()
        .filter_map(|path| std::fs::symlink_metadata(root.join(path)).ok())
        .map(|data| data.len())
        .sum();
    Ok(Plan {
        missing,
        paths,
        bytes,
        left_out,
    })
}

impl NewProjects {
    /// Shows what would go in, and waits for the yes.
    async fn wait_for(&self, root: PathBuf) -> Result<Opened, Failure> {
        let mut plan = plan(&root).await?;
        let id = Uuid::new_v4();
        let left_out_more = plan.left_out.len().saturating_sub(NAMES_SHOWN);
        plan.left_out.truncate(NAMES_SHOWN);
        let opened = Opened::Setup {
            id,
            name: shown_name(&root),
            folder: root.display().to_string(),
            files: plan.paths.len(),
            bytes: plan.bytes,
            left_out: plan.left_out,
            left_out_more,
        };
        *self.waiting.lock().unwrap() = Some(Waiting {
            id,
            root,
            paths: plan.paths,
        });
        Ok(opened)
    }

    async fn open(&self, projects: &Projects, chosen: &Path, home: &Path) -> Result<Opened, Failure> {
        match validate_folder(chosen) {
            Ok(root) => Ok(Opened::Added {
                project: projects.add(&root).await?,
            }),
            Err(failure) if failure.reason == "notARepository" => {
                let root = dunce::canonicalize(chosen).map_err(|_| storage())?;
                may_hold(&root, home)?;
                self.wait_for(root).await
            }
            Err(failure) => Err(failure),
        }
    }

    /// The person's yes. What goes in is what they were shown: a folder that changed since is shown again.
    async fn set_up(&self, projects: &Projects, id: Uuid, home: &Path) -> Result<Opened, Failure> {
        let (root, paths) = self
            .waiting
            .lock()
            .unwrap()
            .as_ref()
            .filter(|waiting| waiting.id == id)
            .map(|waiting| (waiting.root.clone(), waiting.paths.clone()))
            .ok_or_else(|| Failure::new("folderMissing", "Choose the folder again."))?;
        may_hold(&root, home)?;
        if root.join(".git").exists() {
            return self.open(projects, &root, home).await;
        }
        if !set_up(&root, &paths).await? {
            return self.wait_for(root).await;
        }
        self.waiting.lock().unwrap().take();
        Ok(Opened::Added {
            project: projects.add(&root).await?,
        })
    }
}

/// Makes the repository and its commit of exactly `shown`; false (and nothing kept) when the folder holds other files now.
async fn set_up(root: &Path, shown: &[String]) -> Result<bool, Failure> {
    let plan = plan(root).await?;
    if plan.paths != shown {
        return Ok(false);
    }
    let mut made = Made {
        folder: root.join(".git"),
        kept: false,
    };
    init(root).await?;
    identity(|| writer(root)).await?;
    let mut ignore = Ignore::add(root, &plan.missing)?;
    add_all(root).await?;
    let mut added = names(
        &run(writer(root), &["ls-files", "--cached", "-z"], LIST)
            .await
            .map_err(|_| git_failed(&[]))?,
    );
    added.sort();
    if added != shown {
        return Ok(false);
    }
    commit_all(root).await?;
    ignore.kept = true;
    made.kept = true;
    Ok(true)
}

/// The folder's .gitignore with the lines it lacked at its end, put back as it was unless the step kept it.
struct Ignore {
    path: PathBuf,
    /// Its length before; none when it wasn't there.
    before: Option<u64>,
    kept: bool,
}

impl Ignore {
    fn add(root: &Path, missing: &[String]) -> Result<Self, Failure> {
        let path = root.join(".gitignore");
        let data = std::fs::symlink_metadata(&path).ok();
        if missing.is_empty() {
            return Ok(Ignore {
                path,
                before: None,
                kept: true,
            });
        }
        let Some(data) = data else {
            write_new(&path, &lines(missing))?;
            return Ok(Ignore {
                path,
                before: None,
                kept: false,
            });
        };
        if !data.is_file() {
            return Err(Failure::new(
                "ignoreUnusable",
                "This folder’s .gitignore is a link, so Vix Code can’t add to it. Set git up in a terminal.",
            ));
        }
        let ends = std::fs::read(&path).map_err(|_| storage())?.last().is_none_or(|b| *b == b'\n');
        let ignore = Ignore {
            path,
            before: Some(data.len()),
            kept: false,
        };
        let text = format!("{}{}", if ends { "" } else { "\n" }, lines(missing));
        std::fs::File::options()
            .append(true)
            .open(&ignore.path)
            .and_then(|mut file| file.write_all(text.as_bytes()))
            .map_err(|_| storage())?;
        Ok(ignore)
    }
}

impl Drop for Ignore {
    fn drop(&mut self) {
        if self.kept {
            return;
        }
        let _ = match self.before {
            None => std::fs::remove_file(&self.path),
            Some(length) => std::fs::File::options()
                .write(true)
                .open(&self.path)
                .and_then(|file| file.set_len(length)),
        };
    }
}

// MARK: Clone

/// What to clone: an address the person pasted, or a repository they picked from their GitHub list.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Source {
    Address { address: String },
    Repository { repository: String },
}

fn clone_address(text: &str) -> Result<(String, String), Failure> {
    let bad = |words: &str| Failure::new("cloneAddress", words);
    let address = text.trim();
    if address.is_empty() {
        return Err(bad("Paste the repository’s address."));
    }
    if address.len() > 2048 || !start_point::safe_address(address) {
        let web = address
            .split_once("://")
            .map(|(scheme, rest)| (scheme, rest.split('/').next().unwrap_or_default()));
        return Err(bad(match web {
            Some(("https" | "ssh", host)) if host.contains('@') => {
                "That address has a name or a password in it. Paste it without the part before the @."
            }
            _ => "Paste an https or ssh address, such as https://github.com/owner/name or git@github.com:owner/name.git.",
        }));
    }
    let last = address.trim_end_matches('/').rsplit(['/', ':']).next().unwrap_or_default();
    let name = folder_name(last.strip_suffix(".git").unwrap_or(last))?;
    Ok((address.to_owned(), name))
}

fn clone_problem(said: &str) -> Failure {
    let any = |words: &[&str]| words.iter().any(|word| said.contains(word));
    if any(&["Could not resolve host", "Couldn't connect", "Failed to connect", "timed out"]) {
        return Failure::new("cloneOffline", "Couldn’t reach that address. Check it and your connection.");
    }
    if any(&["Host key verification failed"]) {
        return Failure::new(
            "cloneFailed",
            "This computer hasn’t connected to that host over ssh before. Connect once in a terminal, or use the https address.",
        );
    }
    if any(&[
        "not found",
        "Authentication failed",
        "could not read Username",
        "Permission denied",
        "Could not read from remote",
        "terminal prompts disabled",
    ]) {
        return Failure::new(
            "cloneRefused",
            "That repository isn’t there, or git on this computer isn’t signed in to it. Check the address and your access.",
        );
    }
    Failure::new("cloneFailed", "Git couldn’t clone that repository. Nothing was kept.")
}

/// One line of git's progress: the step and its percentage.
fn step(line: &str) -> Option<(&'static str, u8)> {
    let (words, rest) = line.trim().split_once(':')?;
    let step = match words {
        "Receiving objects" => "receiving",
        "Resolving deltas" => "resolving",
        "Updating files" => "files",
        _ => return None,
    };
    let percent = rest.trim_start().split('%').next()?.parse().ok().filter(|p| *p <= 100)?;
    Some((step, percent))
}

/// Clones beside where it goes and moves it there whole, so a stop or a failure leaves nothing. No hook, template or
/// submodule of anyone's runs.
async fn clone(address: &str, folder: &Path, stop: &Notify, mut progress: impl FnMut(&'static str, u8)) -> Result<(), Failure> {
    use tokio::io::AsyncReadExt;
    let failed = || clone_problem("");
    taken(folder)?;
    let parent = folder.parent().ok_or_else(storage)?;
    let mut making = Made {
        folder: parent.join(format!(".vix-code-clone-{}", Uuid::new_v4())),
        kept: false,
    };
    let mut cmd = person(parent);
    cmd.env("LC_ALL", "C").args(["-c", "core.hooksPath=/dev/null"]);
    cmd.args(["clone", "--progress", "--no-recurse-submodules", "--template=", "--", address]);
    cmd.arg(&making.folder)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut cmd = tokio::process::Command::from(cmd);
    // git's helpers are in its group, so a stop can wait for them too.
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.kill_on_drop(true).spawn().map_err(|_| failed())?;
    let group = child.id();
    let mut out = child.stderr.take().ok_or_else(failed)?;
    let reading = async {
        let (mut line, mut last, mut chunk) = (String::new(), String::new(), [0u8; 4096]);
        loop {
            let read = out.read(&mut chunk).await.map_err(|_| failed())?;
            if read == 0 {
                break;
            }
            for c in String::from_utf8_lossy(&chunk[..read]).chars() {
                if !matches!(c, '\r' | '\n') {
                    if line.len() < 1024 {
                        line.push(c);
                    }
                    continue;
                }
                match step(&line) {
                    Some((step, percent)) => progress(step, percent),
                    None if last.len() < 8192 => last.push_str(&line),
                    None => {}
                }
                line.clear();
            }
        }
        last.push_str(&line);
        if child.wait().await.map_err(|_| failed())?.success() {
            Ok(())
        } else {
            Err(clone_problem(&last))
        }
    };
    let ended = tokio::select! {
        biased;
        () = stop.notified() => Err(Failure::new("cancelled", "Stopped. Nothing was kept.")),
        ended = tokio::time::timeout(LONG, reading) => ended.unwrap_or_else(|_| Err(failed())),
    };
    if ended.is_err() {
        end(&mut child, group).await;
    }
    ended?;
    taken(folder)?;
    // Windows doesn't move a folder over an empty one.
    let _ = std::fs::remove_dir(folder);
    std::fs::rename(&making.folder, folder).map_err(|_| storage())?;
    making.kept = true;
    Ok(())
}

/// Ends git and its helpers, and waits until all of them are gone: a helper that outlived git would make the folder again
/// after it was cleared. They are asked first and killed after three seconds.
async fn end(child: &mut tokio::process::Child, group: Option<u32>) {
    #[cfg(unix)]
    if let Some(group) = group.and_then(|id| i32::try_from(id).ok()) {
        for signal in [libc::SIGTERM, libc::SIGKILL] {
            // SAFETY: signals to the group our own child leads.
            unsafe { libc::killpg(group, signal) };
            let gone = async {
                let _ = child.wait().await;
                // SAFETY: signal 0 only asks whether anyone is left in the group.
                while unsafe { libc::killpg(group, 0) } == 0 {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            };
            if tokio::time::timeout(Duration::from_secs(3), gone).await.is_ok() {
                return;
            }
        }
    }
    #[cfg(not(unix))]
    let _ = group;
    let _ = child.kill().await;
}

// MARK: GitHub

fn github_failed() -> Failure {
    Failure::new("githubUnavailable", "GitHub didn’t answer. Check your connection and try again.")
}

fn asks(output: Output) -> Run {
    Run {
        output,
        seconds: 30,
        failed: github_failed,
    }
}

async fn api_lines(gh: &impl Fn() -> Result<tokio::process::Command, Failure>, path: &str, filter: &str) -> Result<Value, Failure> {
    let args = ["api", path, "--jq", filter].map(String::from).to_vec();
    let (bytes, _) = gh_run(gh, GITHUB, args, asks(Output::Bounded(1024 * 1024))).await?;
    serde_json::from_slice(&bytes).map_err(|_| github_failed())
}

fn valid_owner(owner: &str) -> bool {
    (1..=39).contains(&owner.len())
        && !owner.starts_with('-')
        && owner.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// A repository's name as GitHub takes it.
fn valid_repository(name: &str) -> bool {
    (1..=100).contains(&name.len())
        && !name.starts_with('-')
        && !matches!(name, "." | "..")
        && !name.to_ascii_lowercase().ends_with(".git")
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// The person's account and their organisations.
async fn owners(gh: &impl Fn() -> Result<tokio::process::Command, Failure>) -> Result<Vec<String>, Failure> {
    let person = api_lines(gh, "user", "[.login]").await?;
    let organisations = api_lines(gh, "user/orgs?per_page=100", "[.[].login]").await?;
    Ok([person, organisations]
        .iter()
        .filter_map(Value::as_array)
        .flatten()
        .filter_map(Value::as_str)
        .filter(|owner| valid_owner(owner))
        .map(str::to_owned)
        .collect())
}

/// The repositories the person can reach, last changed ones at the top; up to 300.
async fn repositories(gh: &impl Fn() -> Result<tokio::process::Command, Failure>) -> Result<Value, Failure> {
    let mut all = Vec::new();
    let mut more = false;
    for page in 1..=3 {
        let path = format!("user/repos?sort=pushed&per_page=100&page={page}");
        let answer = api_lines(gh, &path, "[.[] | {name: .full_name, private: .private, pushedAt: .pushed_at}]").await?;
        let list = answer.as_array().ok_or_else(github_failed)?;
        more = list.len() == 100;
        all.extend(
            list.iter()
                .filter(|each| each["name"].as_str().is_some_and(crate::issues::valid_repo))
                .cloned(),
        );
        if !more {
            break;
        }
    }
    Ok(json!({ "repositories": all, "more": more }))
}

/// GitHub's address for a repository, over what the person chose in gh.
async fn github_address(gh: &impl Fn() -> Result<tokio::process::Command, Failure>, repository: &str) -> String {
    let args = ["config", "get", "git_protocol", "--host", GITHUB].map(String::from).to_vec();
    let ssh = gh_run(gh, GITHUB, args, asks(Output::Bounded(1024)))
        .await
        .is_ok_and(|(bytes, _)| bytes.trim_ascii() == b"ssh");
    if ssh {
        format!("git@{GITHUB}:{repository}.git")
    } else {
        format!("https://{GITHUB}/{repository}.git")
    }
}

/// One GitHub request: its status and what it answered.
async fn api(gh: &impl Fn() -> Result<tokio::process::Command, Failure>, args: &[String]) -> Result<(u16, Value), Failure> {
    let args = ["api", "--include"]
        .map(String::from)
        .into_iter()
        .chain(args.iter().cloned())
        .collect();
    let (bytes, _) = gh_run(gh, GITHUB, args, asks(Output::Answer(1024 * 1024))).await?;
    let text = String::from_utf8_lossy(&bytes).replace("\r\n", "\n");
    let (head, body) = text.split_once("\n\n").ok_or_else(github_failed)?;
    let status = head
        .split_whitespace()
        .nth(1)
        .filter(|_| head.starts_with("HTTP/"))
        .and_then(|code| code.parse().ok())
        .ok_or_else(github_failed)?;
    if status == 401 {
        return Err(pull_status::signed_out(GITHUB));
    }
    Ok((status, serde_json::from_str(body.trim()).unwrap_or(Value::Null)))
}

/// Whether a repository is on GitHub (as far as the person can see). Anything unclear is a failure, never a no.
async fn on_github(gh: &impl Fn() -> Result<tokio::process::Command, Failure>, repository: &str) -> Result<bool, Failure> {
    match api(gh, &[format!("repos/{repository}")]).await? {
        (200, answer) => Ok(answer["full_name"]
            .as_str()
            .is_some_and(|name| name.eq_ignore_ascii_case(repository))),
        (404, _) => Ok(false),
        _ => Err(github_failed()),
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Published {
    repository: String,
    branch: String,
}

fn push_problem(_: &[u8]) -> Failure {
    Failure::new(
        "githubPushFailed",
        "The repository is on GitHub, but git couldn’t send your commits to it. Git may need your GitHub sign-in: run gh auth setup-git in a terminal, then try again.",
    )
}

/// The branch a folder is on, and that it has a commit.
async fn branch(root: &Path) -> Result<String, Failure> {
    let none = || {
        Failure::new(
            "noCommits",
            "This project has no commit on a branch yet. Commit something, then try again.",
        )
    };
    let bytes = run(git(root), &["symbolic-ref", "--short", "HEAD"], 1024)
        .await
        .map_err(|_| none())?;
    run(git(root), &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], 1024)
        .await
        .map_err(|_| none())?;
    let name = String::from_utf8_lossy(&bytes).trim().to_owned();
    if name.is_empty() || name.starts_with('-') {
        return Err(none());
    }
    Ok(name)
}

/// Puts a project on GitHub: makes the repository, names it origin and sends the branch the folder is on. Trying again
/// goes on from where it stopped: a repository this made is written down before GitHub is asked, and is used again.
async fn publish(
    gh: &impl Fn() -> Result<tokio::process::Command, Failure>,
    projects: &Projects,
    id: Uuid,
    owner: &str,
    name: &str,
    private: bool,
) -> Result<Published, Failure> {
    let project = projects
        .get(id)
        .await
        .ok_or_else(|| Failure::new("projectMissing", "That project isn’t in Vix Code any more."))?;
    if !valid_owner(owner) || !valid_repository(name) {
        return Err(Failure::new(
            "repositoryName",
            "A repository’s name can have letters, numbers, dots, dashes and underscores.",
        ));
    }
    let root = project.root;
    let branch = branch(&root).await?;
    let started = projects.github_started(id);
    let origin = start_point::origin_text(&root).await.ok();
    let ours = |origin: &str| {
        crate::forge::repository_of(origin)
            .zip(started.as_deref())
            .is_some_and(|(there, started)| there.host == GITHUB && there.path.eq_ignore_ascii_case(started))
    };
    if origin.as_deref().is_some_and(|origin| !ours(origin)) {
        return Err(Failure::new("remoteExists", "This project already has a remote named origin."));
    }

    let mut repository = None;
    if let Some(started) = started {
        repository = on_github(gh, &started).await?.then_some(started);
    }
    let repository = match repository {
        Some(repository) => repository,
        None => make(gh, projects, id, owner, name, private).await?,
    };

    if origin.is_none() {
        let address = github_address(gh, &repository).await;
        let mut cmd = writer(&root);
        cmd.args(["remote", "add", "--", "origin", &address]);
        said(cmd, Duration::from_secs(30), push_problem).await?;
    }
    let address = start_point::origin(&root).await?;
    let reference = format!("refs/heads/{branch}");
    let mut cmd = writer(&root);
    cmd.args(["push", "--no-follow-tags", "--recurse-submodules=no", "--", &address]);
    cmd.arg(format!("{reference}:{reference}"));
    said(cmd, LONG, push_problem).await?;
    let mut cmd = writer(&root);
    cmd.args(["update-ref", &format!("refs/remotes/origin/{branch}"), &reference]);
    let _ = said(cmd, Duration::from_secs(30), push_problem).await;
    projects.set_github_started(id, None)?;
    Ok(Published { repository, branch })
}

async fn make(
    gh: &impl Fn() -> Result<tokio::process::Command, Failure>,
    projects: &Projects,
    id: Uuid,
    owner: &str,
    name: &str,
    private: bool,
) -> Result<String, Failure> {
    let repository = format!("{owner}/{name}");
    let name_taken = || {
        Failure::new(
            "repositoryTaken",
            &format!("{repository} is already on GitHub. Choose another name."),
        )
    };
    let person = api_lines(gh, "user", "[.login]").await?;
    if on_github(gh, &repository).await? {
        return Err(name_taken());
    }
    projects.set_github_started(id, Some(&repository))?;
    let path = if person[0].as_str().is_some_and(|login| login.eq_ignore_ascii_case(owner)) {
        "user/repos".to_owned()
    } else {
        format!("orgs/{owner}/repos")
    };
    let args = [
        "--method".into(),
        "POST".into(),
        path,
        "-f".into(),
        format!("name={name}"),
        "-F".into(),
        format!("private={private}"),
    ];
    let (status, answer) = api(gh, &args).await?;
    if status == 201 {
        return Ok(answer["full_name"]
            .as_str()
            .filter(|full| full.eq_ignore_ascii_case(&repository))
            .unwrap_or(&repository)
            .to_owned());
    }
    if (400..500).contains(&status) {
        // GitHub said no, so there is nothing to go on with.
        projects.set_github_started(id, None)?;
    }
    Err(match status {
        422 => name_taken(),
        403 | 404 => Failure::new(
            "repositoryRefused",
            &format!("GitHub doesn’t let you make this repository for {owner}. Choose another owner, or ask one of its admins."),
        ),
        _ => github_failed(),
    })
}

// MARK: Commands

fn home(app: &AppHandle) -> Result<PathBuf, Failure> {
    let home = app.path().home_dir().map_err(|_| storage())?;
    Ok(dunce::canonicalize(&home).unwrap_or(home))
}

async fn pick(app: &AppHandle, title: &str, from: Option<PathBuf>) -> Result<Option<PathBuf>, Failure> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_title(title);
    if let Some(from) = from.filter(|folder| folder.is_dir()) {
        dialog = dialog.set_directory(from);
    }
    dialog.pick_folder(move |folder| {
        let _ = sender.send(folder);
    });
    let Some(folder) = receiver.await.ok().flatten() else {
        return Ok(None);
    };
    folder
        .into_path()
        .map(Some)
        .map_err(|_| Failure::new("folderMissing", "That folder can’t be used."))
}

/// Where new projects go.
#[tauri::command]
pub async fn new_project_place(app: AppHandle, state: State<'_, AppState>) -> Result<Place, Failure> {
    let folder = usual_parent(state.projects.new_project_parent(), &home(&app)?);
    Ok(Place {
        folder: folder.display().to_string(),
    })
}

/// The person chooses where new projects go, in the system's folder dialog; null when they cancel.
#[tauri::command]
pub async fn new_project_choose_place(app: AppHandle, state: State<'_, AppState>) -> Result<Option<Place>, Failure> {
    let home = home(&app)?;
    let now = usual_parent(state.projects.new_project_parent(), &home);
    let Some(folder) = pick(&app, "Choose where new projects go", Some(now)).await? else {
        return Ok(None);
    };
    let folder = ready_parent(&folder, &home)?;
    state.projects.set_new_project_parent(&folder)?;
    Ok(Some(Place {
        folder: folder.display().to_string(),
    }))
}

#[tauri::command]
pub async fn new_project_create(app: AppHandle, state: State<'_, AppState>, name: String) -> Result<Project, Failure> {
    let home = home(&app)?;
    let parent = usual_parent(state.projects.new_project_parent(), &home);
    let project = state.projects.add(&create(&parent, &name, &home).await?).await?;
    crate::commands::project_added(&app, &state, project.id).await;
    Ok(project)
}

async fn joined(app: &AppHandle, state: &AppState, opened: &Opened) {
    if let Opened::Added { project } = opened {
        crate::commands::project_added(app, state, project.id).await;
    }
}

/// Opens a folder from the system's dialog; null when the person cancels.
#[tauri::command]
pub async fn new_project_open(app: AppHandle, state: State<'_, AppState>, new: State<'_, NewProjects>) -> Result<Option<Opened>, Failure> {
    let Some(folder) = pick(&app, "Choose a project folder", None).await? else {
        return Ok(None);
    };
    let opened = new.open(&state.projects, &folder, &home(&app)?).await?;
    joined(&app, &state, &opened).await;
    Ok(Some(opened))
}

/// Sets git up in the folder `new_project_open` answered with `id`.
#[tauri::command]
pub async fn new_project_set_up(
    app: AppHandle,
    state: State<'_, AppState>,
    new: State<'_, NewProjects>,
    id: Uuid,
) -> Result<Opened, Failure> {
    let opened = new.set_up(&state.projects, id, &home(&app)?).await?;
    joined(&app, &state, &opened).await;
    Ok(opened)
}

#[tauri::command]
pub async fn new_project_clone(
    app: AppHandle,
    state: State<'_, AppState>,
    new: State<'_, NewProjects>,
    id: Uuid,
    source: Source,
) -> Result<Project, Failure> {
    let home = home(&app)?;
    let stop = Arc::new(Notify::new());
    new.clones.lock().unwrap().insert(id, stop.clone());
    let cloned = async {
        let address = match source {
            Source::Address { address } => address,
            Source::Repository { repository } if crate::issues::valid_repo(&repository) => {
                github_address(&pull_status::gh, &repository).await
            }
            Source::Repository { .. } => return Err(github_failed()),
        };
        let (address, name) = clone_address(&address)?;
        let folder = ready_parent(&usual_parent(state.projects.new_project_parent(), &home), &home)?.join(name);
        let mut last = None;
        clone(&address, &folder, &stop, |step, percent| {
            if last.replace((step, percent)) != Some((step, percent)) {
                let _ = app.emit(PROGRESS, json!({ "id": id, "step": step, "percent": percent }));
            }
        })
        .await?;
        state.projects.add(&folder).await
    }
    .await;
    new.clones.lock().unwrap().remove(&id);
    let project = cloned?;
    crate::commands::project_added(&app, &state, project.id).await;
    Ok(project)
}

#[tauri::command]
pub fn new_project_clone_stop(new: State<'_, NewProjects>, id: Uuid) {
    if let Some(stop) = new.clones.lock().unwrap().get(&id) {
        stop.notify_one();
    }
}

/// The accounts a repository can be made for: the person's own, then their organisations.
#[tauri::command]
pub async fn github_owners() -> Result<Vec<String>, Failure> {
    owners(&pull_status::gh).await
}

#[tauri::command]
pub async fn github_repositories() -> Result<Value, Failure> {
    repositories(&pull_status::gh).await
}

/// The branch `project_put_on_github` would send, for the words beside its button.
#[tauri::command]
pub async fn project_github_branch(state: State<'_, AppState>, project: Uuid) -> Result<String, Failure> {
    branch(&start_point::project_root(&state, project).await?).await
}

/// Runs only on the person's press of the button that shows this name, owner and visibility.
#[tauri::command]
pub async fn project_put_on_github(
    state: State<'_, AppState>,
    new: State<'_, NewProjects>,
    project: Uuid,
    owner: String,
    name: String,
    private: bool,
) -> Result<Published, Failure> {
    let _one = new.github.lock().await;
    let published = publish(&pull_status::gh, &state.projects, project, &owner, &name, private).await?;
    state.host.projects_changed().await;
    Ok(published)
}

#[cfg(test)]
#[path = "new_project/tests.rs"]
mod tests;
