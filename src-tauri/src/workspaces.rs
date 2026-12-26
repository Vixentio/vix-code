//! A lane's copy as a place to work (gaps 1.2, 1.12, 1.18, 1.19 and 1.21): cancelling a lane while its copy is made,
//! archiving without losing work, sharing `node_modules` with the project folder, rerunning setup and named run
//! actions. The engine makes and removes copies; this module never deletes anything outside the engine's own folder.
//!
//! - **Run actions** live in `.vixentio/project.json`'s `runs` with an engine that takes them (`projectRunsV1`), trusted
//!   with the project file itself (one digest, one dialog). Older engines refuse unknown fields there, so for them, and
//!   for a project file without `runs`, they live in `.vixentio/runs.json`, trusted on its own digest. Either way they
//!   are read again from the project folder before each run and checked against the digest the person allowed.
//!   Each runs as a terminal tab in the lane's copy (terminal_launch.rs): a list of words, never a shell string.
//! - **Setup again** runs the trusted project file's `setup` the same way, in a tab named Setup whose output the
//!   terminal keeps across launches (terminal_saved.rs): the setup log.
//! - **Archive** saves the copy's uncommitted work as a patch (a private git index; the copy's own index and HEAD are
//!   never touched) before the engine removes the copy. A patch that can't be made keeps the copy.
//! - **Dependencies**: the engine's copy already carries the project folder's ignored files (an APFS clone). A copy
//!   without `node_modules` gets a copy-on-write clone of the project folder's, only when the lockfiles are identical.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::AppState;
use crate::failure::Failure;
use crate::projects::{Projects, WorkspaceSettings};
use crate::terminal::{Size, Terminals};
use crate::terminal_launch::Launch;

pub(crate) const RUNS_FILE: &str = "runs.json";
const MAX_RUNS_BYTES: u64 = 16 * 1024;
pub(crate) const MAX_ACTIONS: usize = 12;
const MAX_NAME: usize = 40;
const MAX_COMMAND: usize = 300;
const MAX_WORDS: usize = 32;
/// The tab setup runs in; no run action may take its name.
pub(crate) const SETUP_TAB: &str = "Setup";
/// A patch bigger than this isn't made (the copy is kept instead).
pub(crate) const MAX_PATCH: usize = 64 * 1024 * 1024;
/// Untracked files a patch would carry, in all.
const MAX_UNTRACKED: u64 = 256 * 1024 * 1024;
const LOCKFILE_LIMIT: u64 = 64 * 1024 * 1024;
/// Lockfiles, in the order a project's is found.
pub(crate) const LOCKFILES: &[&str] = &[
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
];
const SHELLS: &[&str] = &[
    "sh",
    "ash",
    "bash",
    "dash",
    "zsh",
    "fish",
    "csh",
    "tcsh",
    "ksh",
    "nu",
    "pwsh",
    "powershell",
    "cmd",
    "env",
    "eval",
    "exec",
    "xargs",
    "busybox",
    "sudo",
    "doas",
    "su",
];

// MARK: Run actions

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RunMode {
    /// A new run stops the earlier run of the same action first.
    #[default]
    Exclusive,
    /// Runs alongside the earlier ones.
    Concurrent,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct RunAction {
    pub name: String,
    pub command: String,
    pub mode: RunMode,
    #[serde(skip)]
    pub argv: Vec<String>,
}

/// Which file a project's run actions came from, and so which trust covers them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RunsSource {
    /// `.vixentio/project.json`'s `runs` (`projectRunsV1`): the digest is the project file's, trusted with it.
    ProjectFile,
    /// `.vixentio/runs.json`, trusted on its own.
    #[default]
    RunsFile,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct RunsFile {
    pub sha256: String,
    pub actions: Vec<RunAction>,
    pub source: RunsSource,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawFile {
    runs: Vec<RawAction>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RawAction {
    name: String,
    command: String,
    #[serde(default)]
    mode: RunMode,
}

fn invalid_runs() -> Failure {
    Failure::new(
        "invalidRunsFile",
        "Check .vixentio/runs.json: each run action needs a short name and a one-line command of plain words.",
    )
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub(crate) fn sha256(bytes: &[u8]) -> String {
    hex(ring::digest::digest(&ring::digest::SHA256, bytes).as_ref())
}

/// A command as the words a terminal tab runs: one line of plain words separated by spaces. Nothing a shell would
/// read differently is allowed (quotes, pipes, redirects, globs, variables, `..`, absolute paths), and the program is
/// a name found on the PATH, never a shell. The words are passed as given (`terminal_launch::EXEC`); refusing these
/// keeps what the trust dialog shows exactly what runs.
pub(crate) fn command_words(text: &str) -> Option<Vec<String>> {
    if text.trim().is_empty() || !crate::confirm::shown_whole(text, MAX_COMMAND) {
        return None;
    }
    let words: Vec<String> = text.split(' ').filter(|w| !w.is_empty()).map(str::to_owned).collect();
    if words.is_empty() || words.len() > MAX_WORDS {
        return None;
    }
    const SPECIAL: &[char] = &[
        '|', '&', ';', '<', '>', '(', ')', '$', '`', '\\', '"', '\'', '*', '?', '[', ']', '{', '}', '~', '#', '!',
    ];
    if words.iter().any(|w| w.contains(SPECIAL) || w.contains("..") || w.starts_with('/')) {
        return None;
    }
    let program = words[0].to_ascii_lowercase();
    let first = program.chars().next()?;
    let named = (first.is_ascii_alphanumeric() || first == '_')
        && program
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '+' | '-'));
    let stem = program.split('.').next().unwrap_or_default();
    (named && !SHELLS.contains(&stem)).then_some(words)
}

/// `.vixentio/runs.json`'s bytes, checked: `{"runs":[{"name":…,"command":…,"mode":"exclusive"|"concurrent"}]}`, at
/// most 12 actions with unique names of up to 40 characters, and no other field.
pub(crate) fn parse_runs(bytes: &[u8]) -> Result<RunsFile, Failure> {
    if bytes.len() as u64 > MAX_RUNS_BYTES || std::str::from_utf8(bytes).is_err() {
        return Err(invalid_runs());
    }
    let raw: RawFile = serde_json::from_slice(bytes).map_err(|_| invalid_runs())?;
    Ok(RunsFile {
        sha256: sha256(bytes),
        actions: checked_actions(raw.runs).ok_or_else(invalid_runs)?,
        source: RunsSource::RunsFile,
    })
}

/// At most 12 actions with unique names of up to 40 characters (never Setup's or the dev server's), each command plain
/// words (`command_words`); None otherwise.
pub(crate) fn checked_actions(raw: Vec<RawAction>) -> Option<Vec<RunAction>> {
    if raw.len() > MAX_ACTIONS {
        return None;
    }
    let mut names = HashSet::new();
    let mut actions = Vec::new();
    for action in raw {
        let name = action.name;
        let lower = name.to_lowercase();
        if name.trim() != name
            || name.is_empty()
            || !crate::confirm::shown_whole(&name, MAX_NAME)
            || lower == SETUP_TAB.to_lowercase()
            || lower == "dev server"
            || !names.insert(lower)
        {
            return None;
        }
        let argv = command_words(&action.command)?;
        actions.push(RunAction {
            name,
            command: action.command,
            mode: action.mode,
            argv,
        });
    }
    Some(actions)
}

const MAX_PROJECT_FILE_BYTES: u64 = 64 * 1024;

fn invalid_project_runs() -> Failure {
    Failure::new(
        "invalidRunsFile",
        "Check the run actions in .vixentio/project.json: each needs a short name and a one-line command of plain words.",
    )
}

/// `.vixentio/project.json`'s `runs`, read from the project folder (a regular file, never through a link): None when
/// the file or the field isn't there. The digest is the whole file's, which is what the engine and the trust use.
pub(crate) fn read_project_file_runs(root: &Path) -> Result<Option<RunsFile>, Failure> {
    let folder = root.join(".vixentio");
    match std::fs::symlink_metadata(&folder) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.file_type().is_dir() => {}
        _ => return Err(invalid_project_runs()),
    }
    let bytes = match read_regular(&folder.join("project.json"), MAX_PROJECT_FILE_BYTES) {
        Ok(None) => return Ok(None),
        Ok(Some(bytes)) => bytes,
        Err(()) => return Err(invalid_project_runs()),
    };
    let Ok(Value::Object(mut fields)) = serde_json::from_slice::<Value>(&bytes) else {
        // The engine says what's wrong with a project file that isn't one; it has no run actions here.
        return Ok(None);
    };
    let Some(runs) = fields.remove("runs") else { return Ok(None) };
    let raw: Vec<RawAction> = serde_json::from_value(runs).map_err(|_| invalid_project_runs())?;
    Ok(Some(RunsFile {
        sha256: sha256(&bytes),
        actions: checked_actions(raw).ok_or_else(invalid_project_runs)?,
        source: RunsSource::ProjectFile,
    }))
}

/// The project's run actions: the project file's when the engine takes them there (`project_runs`) and it has some,
/// else `.vixentio/runs.json`'s.
pub(crate) fn read_project_runs(root: &Path, project_runs: bool) -> Result<Option<RunsFile>, Failure> {
    if project_runs {
        if let Some(file) = read_project_file_runs(root)? {
            return Ok(Some(file));
        }
    }
    read_runs(root)
}

/// Whether the person allowed exactly these run actions: the project file's trust for its own, the run actions' for
/// `runs.json`.
pub(crate) fn runs_trusted(registry: &Projects, project: Uuid, file: &RunsFile) -> bool {
    let approved = match file.source {
        RunsSource::ProjectFile => registry.approved_file(project),
        RunsSource::RunsFile => registry.approved_runs(project),
    };
    approved.as_deref() == Some(file.sha256.as_str())
}

/// A regular file in the project folder, read without following a link, bounded; None when it isn't there.
fn read_regular(path: &Path, limit: u64) -> Result<Option<Vec<u8>>, ()> {
    match std::fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
        Ok(meta) if !meta.file_type().is_file() || meta.len() > limit => return Err(()),
        Ok(_) => {}
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NOFOLLOW);
    let file = options.open(path).map_err(|_| ())?;
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes).map_err(|_| ())?;
    if bytes.len() as u64 > limit {
        return Err(());
    }
    Ok(Some(bytes))
}

/// The project's run actions, from the project folder (authoritative, as the engine reads the project file): None
/// when it has none. A `.vixentio` that's a link, or a file that's a link or too big, is refused.
pub(crate) fn read_runs(root: &Path) -> Result<Option<RunsFile>, Failure> {
    let folder = root.join(".vixentio");
    match std::fs::symlink_metadata(&folder) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.file_type().is_dir() => {}
        _ => return Err(invalid_runs()),
    }
    match read_regular(&folder.join(RUNS_FILE), MAX_RUNS_BYTES) {
        Ok(None) => Ok(None),
        Ok(Some(bytes)) => parse_runs(&bytes).map(Some),
        Err(()) => Err(invalid_runs()),
    }
}

/// The trust dialog's lines for run actions, each shown whole.
pub(crate) fn runs_summary(actions: &[RunAction]) -> Vec<String> {
    let mut lines = vec![match actions.len() {
        0 => "Lists no run actions.".to_string(),
        1 => "1 run action, started from an agent’s terminal:".to_string(),
        n => format!("{n} run actions, each started from an agent’s terminal:"),
    }];
    for action in actions {
        let several = if action.mode == RunMode::Concurrent {
            " (can run several at once)"
        } else {
            ""
        };
        lines.push(format!("  {}: {}{several}", action.name, action.command));
    }
    lines
}

/// The inspection's run actions for the webview: `runs` (the digest and actions), whether they're trusted, or why the
/// file can't be used.
pub(crate) fn add_runs(result: &mut Value, registry: &Projects, project: &crate::projects::Project, project_runs: bool) {
    match read_project_runs(&project.root, project_runs) {
        Ok(Some(file)) => {
            result["runsTrusted"] = json!(runs_trusted(registry, project.id, &file));
            result["runs"] = json!(file);
        }
        Ok(None) => {}
        Err(error) => result["runsError"] = json!(error.message),
    }
}

// MARK: The registry

/// What this module remembers while the app runs: starts in flight and the ones cancelled, and which tab runs which
/// action in which lane (for exclusive runs). The folder patches are kept in.
pub struct Workspaces {
    starting: Mutex<HashSet<Uuid>>,
    cancelled: Mutex<HashSet<Uuid>>,
    runs: Mutex<HashMap<Uuid, Vec<(String, Uuid)>>>,
    archive: PathBuf,
}

impl Workspaces {
    pub(crate) fn new(archive: PathBuf) -> Self {
        Workspaces {
            starting: Default::default(),
            cancelled: Default::default(),
            runs: Default::default(),
            archive,
        }
    }

    pub(crate) fn begin_start(&self, thread: Uuid) {
        self.starting.lock().unwrap().insert(thread);
        self.cancelled.lock().unwrap().remove(&thread);
    }

    /// The start answered: whether the person cancelled it meanwhile.
    pub(crate) fn end_start(&self, thread: Uuid) -> bool {
        self.starting.lock().unwrap().remove(&thread);
        self.cancelled.lock().unwrap().remove(&thread)
    }

    /// Cancel a start still making its copy: true when one was in flight (its lane is removed once it answers).
    pub(crate) fn cancel_start(&self, thread: Uuid) -> bool {
        let starting = self.starting.lock().unwrap();
        starting.contains(&thread) && self.cancelled.lock().unwrap().insert(thread)
    }

    fn take_runs(&self, lane: Uuid, name: &str) -> Vec<Uuid> {
        let mut runs = self.runs.lock().unwrap();
        let Some(list) = runs.get_mut(&lane) else { return Vec::new() };
        let (taken, kept): (Vec<_>, Vec<_>) = std::mem::take(list).into_iter().partition(|(n, _)| n == name);
        *list = kept;
        taken.into_iter().map(|(_, tab)| tab).collect()
    }

    fn remember_run(&self, lane: Uuid, name: &str, tab: Uuid) {
        self.runs.lock().unwrap().entry(lane).or_default().push((name.to_owned(), tab));
    }

    pub(crate) fn forget_lane(&self, lane: Uuid) {
        self.runs.lock().unwrap().remove(&lane);
        self.cancelled.lock().unwrap().remove(&lane);
    }

    /// Where the archive keeps its patches and the teardowns' logs.
    pub(crate) fn archive(&self) -> &Path {
        &self.archive
    }

    pub(crate) fn patch_path(&self, thread: Uuid) -> PathBuf {
        self.archive.join(format!("{thread}.patch"))
    }

    /// Keeps the person's own changes as the patch a new lane starts from, until the engine has read it (`forget_patch`).
    pub(crate) fn keep_patch(&self, thread: Uuid, patch: &[u8]) -> Result<PathBuf, Failure> {
        let path = self.patch_path(thread);
        // The id is a new lane's: a saved patch under it belongs to another.
        if std::fs::symlink_metadata(&path).is_ok() {
            return Err(Failure::invalid("Choose a new request."));
        }
        save_private(&path, patch)?;
        Ok(path)
    }

    pub(crate) fn forget_patch(&self, thread: Uuid) {
        let _ = std::fs::remove_file(self.patch_path(thread));
    }

    /// The lane's saved patch, when there is one: a regular file in the archive folder, named by the lane's id.
    pub(crate) fn saved_patch(&self, thread: Uuid) -> Option<PathBuf> {
        let path = self.patch_path(thread);
        patch_size(&path).filter(|&bytes| bytes > 0).map(|_| path)
    }
}

/// Starts a tab running `argv` in the lane's copy, named `name`. An exclusive run first closes the earlier run of
/// the same action (its processes are hung up as any closed terminal's are).
async fn start_tab(
    terminals: &Terminals,
    workspaces: &Workspaces,
    lane: Uuid,
    port: Option<u16>,
    size: Size,
    action: RunAction,
) -> Result<Value, Failure> {
    let RunAction { name, argv, mode, .. } = action;
    if mode == RunMode::Exclusive {
        for tab in workspaces.take_runs(lane, &name) {
            let _ = terminals.close(tab);
        }
    }
    let (id, _) = terminals.create(lane, port, size, &Launch::Command { argv }, None).await?;
    let title = terminals.rename(id, &name).unwrap_or_else(|_| name.clone());
    workspaces.remember_run(lane, &name, id);
    Ok(json!({ "id": id, "title": title }))
}

async fn lane_project(state: &AppState, terminals: &Terminals, lane: Uuid) -> Result<crate::projects::Project, Failure> {
    let id = terminals
        .lane_project(lane)
        .ok_or_else(|| Failure::new("laneNotFound", "This agent has no copy to run in."))?;
    state
        .projects
        .get(id)
        .await
        .ok_or_else(|| Failure::new("projectMissing", "That project isn't in Vix Code any more."))
}

/// The trusted action named `name`, from the project folder's file as it is now.
fn trusted_action(registry: &Projects, project: &crate::projects::Project, name: &str, project_runs: bool) -> Result<RunAction, Failure> {
    let file = read_project_runs(&project.root, project_runs)?
        .ok_or_else(|| Failure::new("noRunActions", "This project lists no run actions."))?;
    if !runs_trusted(registry, project.id, &file) {
        return Err(Failure::new("runsChanged", "Review the project's run actions before running them."));
    }
    file.actions
        .into_iter()
        .find(|action| action.name == name)
        .ok_or_else(|| Failure::new("noRunAction", "That run action isn't in the project file any more."))
}

// MARK: Dependencies

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub(crate) enum Dependencies {
    /// The project folder has no package.json at its top.
    None,
    /// The person turned sharing off for this project.
    Off,
    /// No lockfile, so nothing says two copies need the same packages.
    Unlocked,
    /// The copy's lockfile isn't the project folder's: never shared.
    Differs { lockfile: String },
    /// The copy has `node_modules` and the same lockfile.
    Shared { lockfile: String },
    /// The copy had none; a copy-on-write clone of the project folder's was made.
    Cloned { lockfile: String },
    /// Same lockfile, but there's nothing to share (or this disk can't clone).
    Missing { lockfile: String },
}

fn is_real_dir(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_dir())
}

/// The project folder's dependencies against a lane's copy, cloning `node_modules` in when the copy has none and the
/// lockfiles are byte for byte the same. Never removes or replaces anything; `clone` is the only write.
pub(crate) fn dependencies(main: &Path, copy: &Path, on: bool, clone: impl Fn(&Path, &Path) -> std::io::Result<()>) -> Dependencies {
    if !matches!(read_regular(&main.join("package.json"), LOCKFILE_LIMIT), Ok(Some(_))) {
        return Dependencies::None;
    }
    if !on {
        return Dependencies::Off;
    }
    let Some((name, ours)) = LOCKFILES
        .iter()
        .find_map(|name| read_regular(&main.join(name), LOCKFILE_LIMIT).ok().flatten().map(|b| (*name, b)))
    else {
        return Dependencies::Unlocked;
    };
    let lockfile = name.to_owned();
    if read_regular(&copy.join(name), LOCKFILE_LIMIT).ok().flatten().as_deref() != Some(ours.as_slice()) {
        return Dependencies::Differs { lockfile };
    }
    let target = copy.join("node_modules");
    match std::fs::symlink_metadata(&target) {
        Ok(meta) if meta.file_type().is_dir() => return Dependencies::Shared { lockfile },
        Ok(_) => return Dependencies::Missing { lockfile },
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Dependencies::Missing { lockfile },
        Err(_) => {}
    }
    let source = main.join("node_modules");
    if !is_real_dir(&source) || clone(&source, &target).is_err() {
        return Dependencies::Missing { lockfile };
    }
    Dependencies::Cloned { lockfile }
}

/// A copy-on-write clone of a folder (APFS `clonefile`): instant, and the copy's changes never reach the original. On
/// another file system, or another system, nothing is made.
pub(crate) fn clone_folder(source: &Path, target: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        extern "C" {
            fn clonefile(src: *const libc::c_char, dst: *const libc::c_char, flags: u32) -> libc::c_int;
        }
        const CLONE_NOFOLLOW: u32 = 1;
        let from = CString::new(source.as_os_str().as_bytes())?;
        let to = CString::new(target.as_os_str().as_bytes())?;
        // SAFETY: both are valid NUL-terminated paths that outlive the call.
        if unsafe { clonefile(from.as_ptr(), to.as_ptr(), CLONE_NOFOLLOW) } == 0 {
            return Ok(());
        }
        Err(std::io::Error::last_os_error())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (source, target);
        Err(std::io::Error::from(std::io::ErrorKind::Unsupported))
    }
}

// MARK: Patches

fn no_patch() -> Failure {
    Failure::new(
        "patchUnavailable",
        "Vix Code couldn't save this agent's changes as a patch, so it kept the copy.",
    )
}

pub(crate) async fn run_git(mut cmd: std::process::Command, args: &[&str], limit: usize) -> Result<Vec<u8>, Failure> {
    cmd.args(args);
    let output = tokio::time::timeout(
        Duration::from_secs(120),
        tokio::process::Command::from(cmd)
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| no_patch())?
    .map_err(|_| no_patch())?;
    if !output.status.success() || output.stdout.len() > limit {
        return Err(no_patch());
    }
    Ok(output.stdout)
}

/// A private git folder for one patch: its own index and object store (the copy's objects only read through
/// alternates), and no configuration of the copy's, so its filters, drivers and hooks never run.
pub(crate) struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

impl Scratch {
    pub(crate) fn new(head: &str) -> Result<Self, Failure> {
        let dir = std::env::temp_dir().join(format!("vix-patch-{}", Uuid::new_v4()));
        private_folder(&dir).map_err(|_| no_patch())?;
        let scratch = Scratch(dir);
        std::fs::create_dir(scratch.0.join("refs")).map_err(|_| no_patch())?;
        std::fs::create_dir(scratch.0.join("objects")).map_err(|_| no_patch())?;
        std::fs::write(scratch.0.join("HEAD"), head).map_err(|_| no_patch())?;
        if head.len() == 64 {
            std::fs::write(
                scratch.0.join("config"),
                "[core]\nrepositoryformatversion = 1\n[extensions]\nobjectformat = sha256\n",
            )
            .map_err(|_| no_patch())?;
        }
        Ok(scratch)
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }

    pub(crate) fn git(&self, copy: &Path) -> std::process::Command {
        let copy = dunce::simplified(copy);
        let mut cmd = crate::base_diff::git(copy);
        cmd.env("GIT_DIR", &self.0)
            .env("GIT_WORK_TREE", copy)
            .env("GIT_INDEX_FILE", self.0.join("index"))
            .env("GIT_OBJECT_DIRECTORY", self.0.join("objects"))
            .env("GIT_ALTERNATE_OBJECT_DIRECTORIES", copy.join(".git/objects"))
            .arg("-c")
            .arg(format!("core.excludesFile={}", copy.join(".git/info/exclude").display()));
        cmd
    }
}

/// The copy's files as they are now (the ones it doesn't ignore), staged in a private index over its HEAD, and that
/// HEAD. The copy's own index, HEAD and files are only read.
pub(crate) async fn staged_work(copy: &Path) -> Result<(Scratch, String), Failure> {
    let head = run_git(crate::base_diff::git(copy), &["rev-parse", "--verify", "HEAD^{commit}"], 1024).await?;
    let head = String::from_utf8(head).map_err(|_| no_patch())?.trim().to_owned();
    if !(head.len() == 40 || head.len() == 64) || !head.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(no_patch());
    }
    let scratch = Scratch::new(&head)?;
    run_git(scratch.git(copy), &["read-tree", &head], 0).await?;
    crate::lane_folders::mark(copy, || scratch.git(copy)).await?;
    // Bound what the new files would add to the scratch store before hashing them.
    let untracked = run_git(
        scratch.git(copy),
        &["ls-files", "--others", "--exclude-standard", "-z"],
        16 * 1024 * 1024,
    )
    .await?;
    let mut total = 0u64;
    for name in untracked.split(|&b| b == 0).filter(|n| !n.is_empty()) {
        let name = std::str::from_utf8(name).map_err(|_| no_patch())?;
        total += std::fs::symlink_metadata(copy.join(name)).map(|m| m.len()).unwrap_or(0);
        if total > MAX_UNTRACKED {
            return Err(no_patch());
        }
    }
    run_git(scratch.git(copy), &["add", "-A", "--", "."], 0).await?;
    Ok((scratch, head))
}

/// The copy's uncommitted work against its HEAD, as a binary patch `git apply` takes: tracked changes and new files
/// the copy doesn't ignore. None when there's none.
pub(crate) async fn uncommitted_patch(copy: &Path) -> Result<Option<Vec<u8>>, Failure> {
    let (scratch, head) = staged_work(copy).await?;
    let patch = run_git(
        scratch.git(copy),
        &[
            "diff",
            "--cached",
            "--binary",
            "--full-index",
            "--no-color",
            "--no-textconv",
            "--no-ext-diff",
            &head,
        ],
        MAX_PATCH,
    )
    .await?;
    Ok((!patch.is_empty()).then_some(patch))
}

/// What the person changed in these files of their folder, against its HEAD, as a patch like `uncommitted_patch`'s. Their
/// index, HEAD and files are only read, and no hook, filter or driver of the project's runs. The caller checked the paths.
pub(crate) async fn chosen_patch(root: &Path, paths: &[String]) -> Result<Vec<u8>, Failure> {
    let head = run_git(crate::base_diff::git(root), &["rev-parse", "--verify", "HEAD^{commit}"], 1024).await?;
    let head = String::from_utf8(head).map_err(|_| no_patch())?.trim().to_owned();
    let scratch = Scratch::new(&head)?;
    run_git(scratch.git(root), &["read-tree", &head], 0).await?;
    let mut add = scratch.git(root);
    add.arg("--literal-pathspecs").args(["add", "-A", "--"]).args(paths);
    run_git(add, &[], 0).await?;
    run_git(
        scratch.git(root),
        &[
            "diff",
            "--cached",
            "--binary",
            "--full-index",
            "--no-color",
            "--no-textconv",
            "--no-ext-diff",
            &head,
        ],
        MAX_PATCH,
    )
    .await
}

/// Makes one new folder, owner-only; it fails when something is already there.
pub(crate) fn private_folder(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    return std::os::unix::fs::DirBuilderExt::mode(&mut std::fs::DirBuilder::new(), 0o700).create(path);
    #[cfg(not(unix))]
    std::fs::create_dir(path)
}

/// Writes a patch (or the teardowns' logs) owner-only, through a temporary file renamed into place, never through a link.
pub(crate) fn save_private(path: &Path, bytes: &[u8]) -> Result<(), Failure> {
    let folder = path.parent().ok_or_else(no_patch)?;
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(folder).map_err(|_| no_patch())?;
    if std::fs::symlink_metadata(folder).map_or(true, |m| !m.file_type().is_dir()) {
        return Err(no_patch());
    }
    let temporary = folder.join(format!(".{}.tmp", Uuid::new_v4()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let written = options.open(&temporary).and_then(|mut file| {
        use std::io::Write;
        file.write_all(bytes)?;
        file.sync_all()
    });
    if written.is_err() || std::fs::rename(&temporary, path).is_err() {
        let _ = std::fs::remove_file(&temporary);
        return Err(no_patch());
    }
    Ok(())
}

fn patch_size(path: &Path) -> Option<u64> {
    std::fs::symlink_metadata(path)
        .ok()
        .filter(|m| m.file_type().is_file())
        .map(|m| m.len())
}

/// The engine refuses to remove a lane whose agent is still stopping; ask a few times.
/// The answer is how the project's teardown went in the copy, when it has one (teardown.rs).
pub(crate) async fn archive_when_stopped(
    session: &crate::engine::Session,
    projects: &Projects,
    workspaces: &Workspaces,
    thread: Uuid,
) -> Result<Option<crate::teardown::Teardown>, Failure> {
    for attempt in 0..20 {
        match session.remove_lane(projects, workspaces.archive(), thread).await {
            Err(error) if error.reason == "laneRunning" && attempt < 19 => tokio::time::sleep(Duration::from_millis(500)).await,
            other => return other,
        }
    }
    Ok(None)
}

/// After a cancelled start answered: stop its agent, then remove the lane and its copy.
pub(crate) async fn remove_cancelled(
    session: &crate::engine::Session,
    projects: &Projects,
    terminals: &Terminals,
    workspaces: &Workspaces,
    thread: Uuid,
) {
    let _ = session
        .request("thread.stop", json!({ "thread": thread }), Some(Duration::from_secs(30)))
        .await;
    let _ = archive_when_stopped(session, projects, workspaces, thread).await;
    terminals.forget_lane(thread);
    workspaces.forget_lane(thread);
}

pub(crate) fn cancelled_failure() -> Failure {
    Failure::new("startCancelled", "The new agent was cancelled and its copy removed.")
}

// MARK: Commands

/// Runs one of the project's trusted run actions in the lane's copy: `{ id, title }` of its terminal tab. The webview
/// names the action; the words come from the project folder's file, read now and checked against the trusted digest.
#[tauri::command]
pub(crate) async fn environment_run(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<Terminals>>,
    workspaces: State<'_, Arc<Workspaces>>,
    thread: Uuid,
    name: String,
    cols: u16,
    rows: u16,
) -> Result<Value, Failure> {
    let size = Size::checked(cols, rows)?;
    let project = lane_project(&state, &terminals, thread).await?;
    let session = state.engine.session().await.ok();
    let project_runs = session
        .as_ref()
        .is_some_and(|s| s.features.project_runs == crate::features::Availability::Available);
    let action = trusted_action(&state.projects, &project, &name, project_runs)?;
    let port = session.and_then(|session| session.environments.port(thread));
    start_tab(&terminals, &workspaces, thread, port, size, action).await
}

/// Runs the trusted project file's setup again in the lane's copy, in a tab named Setup (an earlier Setup tab of the
/// lane is closed first). Its output is the setup's log, kept with the lane's tabs.
#[tauri::command]
pub(crate) async fn environment_setup(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<Terminals>>,
    workspaces: State<'_, Arc<Workspaces>>,
    thread: Uuid,
    cols: u16,
    rows: u16,
) -> Result<Value, Failure> {
    let size = Size::checked(cols, rows)?;
    let project = lane_project(&state, &terminals, thread).await?;
    let session = state.engine.session().await?;
    let inspection = session.inspect(&state.projects, &project).await?;
    if inspection["trusted"] != true {
        return Err(Failure::new(
            "projectFileChanged",
            "Review the current project file before running it.",
        ));
    }
    let setup = inspection["file"]["setup"]
        .as_str()
        .ok_or_else(|| Failure::new("noSetup", "The project file has no setup command."))?;
    let argv = command_words(setup).ok_or_else(|| {
        Failure::new(
            "setupUnrunnable",
            "Vix Code can only run a setup of plain words in a terminal (no quotes, pipes or variables).",
        )
    })?;
    let port = session.environments.port(thread);
    let action = RunAction {
        name: SETUP_TAB.to_owned(),
        command: setup.to_owned(),
        mode: RunMode::Exclusive,
        argv,
    };
    start_tab(&terminals, &workspaces, thread, port, size, action).await
}

/// Cancels a lane whose copy is still being made: `{ cancelled }`. When the engine answers its start, Rust stops the
/// agent and removes the lane and its copy; the start answers `startCancelled`.
///
/// An engine that says `startProgressV1` stops the copy or setup at once (`thread.cancelStart`) and the start answers
/// `startCancelled` with its copy gone; `stopping` says so. The local mark stays too: a lane the engine made just before
/// the cancel reached it is still removed when its start answers.
#[tauri::command]
pub(crate) async fn thread_cancel_start(
    state: State<'_, AppState>,
    workspaces: State<'_, Arc<Workspaces>>,
    thread: Uuid,
) -> Result<Value, Failure> {
    let local = workspaces.cancel_start(thread);
    let mut engine = None;
    if let Ok(session) = state.engine.session().await {
        if session.features.start_progress == crate::features::Availability::Available {
            let answer = session
                .request("thread.cancelStart", json!({ "thread": thread }), Some(Duration::from_secs(10)))
                .await;
            engine = Some(answer.is_ok_and(|value| value["cancelled"] == true));
        }
    }
    Ok(cancel_answer(local, engine))
}

/// `{ cancelled, stopping }`: cancelled when either Rust or the engine had the start; stopping when the engine stops it
/// now (rather than once its copy is made).
pub(crate) fn cancel_answer(local: bool, engine: Option<bool>) -> Value {
    let stopping = engine == Some(true);
    json!({ "cancelled": local || stopping, "stopping": stopping })
}

/// A lane's dependencies against its project folder, cloning `node_modules` in when that's safe (`Dependencies`).
#[tauri::command]
pub(crate) async fn workspace_dependencies(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<Terminals>>,
    thread: Uuid,
) -> Result<Dependencies, Failure> {
    let project = lane_project(&state, &terminals, thread).await?;
    let copy = terminals
        .lane_copy(thread)
        .filter(|copy| copy.is_dir())
        .ok_or_else(|| Failure::new("copyUnavailable", "This agent's copy isn't available."))?;
    let on = state.projects.shares_dependencies(project.id);
    tauri::async_runtime::spawn_blocking(move || dependencies(&project.root, &copy, on, clone_folder))
        .await
        .map_err(|_| Failure::new("copyUnavailable", "This agent's copy isn't available."))
}

/// The archive settings and the projects that don't share dependencies.
#[tauri::command]
pub(crate) async fn workspace_settings(state: State<'_, AppState>) -> Result<Value, Failure> {
    let settings = state.projects.workspaces();
    Ok(json!({
        "archiveDays": settings.archive_days,
        "archiveOnMerge": settings.archive_on_merge,
        "dependenciesOff": state.projects.dependencies_off(),
    }))
}

#[tauri::command]
pub(crate) async fn workspace_settings_set(state: State<'_, AppState>, archive_days: u32, archive_on_merge: bool) -> Result<(), Failure> {
    state.projects.set_workspaces(WorkspaceSettings {
        archive_days,
        archive_on_merge,
    })
}

#[tauri::command]
pub(crate) async fn project_dependencies_set(state: State<'_, AppState>, project: Uuid, on: bool) -> Result<(), Failure> {
    state.projects.set_shares_dependencies(project, on)
}

/// Frees an archived lane's disk: saves its uncommitted work as a patch (none is written for a clean copy), then the
/// engine runs the project's teardown and removes the lane and its copy. A patch that can't be made keeps everything.
/// `{ patch, bytes, teardown }`.
#[tauri::command]
pub(crate) async fn workspace_free(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<Terminals>>,
    attachments: State<'_, Arc<crate::attachments::Store>>,
    workspaces: State<'_, Arc<Workspaces>>,
    thread: Uuid,
) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    let copy = terminals
        .lane_copy(thread)
        .filter(|copy| copy.is_dir())
        .ok_or_else(|| Failure::new("copyUnavailable", "Vix Code can't find this agent's copy, so it kept everything."))?;
    let path = workspaces.patch_path(thread);
    let bytes = match uncommitted_patch(&copy).await? {
        Some(patch) => {
            save_private(&path, &patch)?;
            patch.len()
        }
        None => 0,
    };
    let teardown = archive_when_stopped(&session, &state.projects, &workspaces, thread).await?;
    terminals.forget_lane(thread);
    attachments.forget_thread(thread);
    workspaces.forget_lane(thread);
    Ok(json!({ "patch": bytes > 0, "bytes": bytes, "teardown": teardown }))
}

/// The last teardowns' logs, newest first (teardown.rs): `[{ thread, project, at, state, lines }]`.
#[tauri::command]
pub(crate) async fn workspace_teardowns(workspaces: State<'_, Arc<Workspaces>>) -> Result<Vec<crate::teardown::Log>, Failure> {
    Ok(crate::teardown::logs(workspaces.archive()))
}

/// Whether an archived lane's changes were saved as a patch, and its size.
#[tauri::command]
pub(crate) async fn workspace_patch(workspaces: State<'_, Arc<Workspaces>>, thread: Uuid) -> Result<Value, Failure> {
    Ok(match patch_size(&workspaces.patch_path(thread)) {
        Some(bytes) => json!({ "patch": true, "bytes": bytes }),
        None => json!({ "patch": false }),
    })
}

/// Shows an archived lane's saved patch in Finder (macOS). The path is Rust's: the lane's id names it.
#[tauri::command]
pub(crate) async fn workspace_patch_reveal(workspaces: State<'_, Arc<Workspaces>>, thread: Uuid) -> Result<(), Failure> {
    let path = workspaces.patch_path(thread);
    if patch_size(&path).is_none() {
        return Err(Failure::new("noPatch", "No saved changes for this agent."));
    }
    #[cfg(target_os = "macos")]
    {
        let shown = tokio::process::Command::new("/usr/bin/open")
            .arg("-R")
            .arg(&path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await
            .is_ok_and(|s| s.success());
        if shown {
            return Ok(());
        }
    }
    Err(Failure::new("revealUnavailable", "Vix Code couldn't show the patch."))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("vix-ws-{name}-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn a_cancel_says_whether_the_engine_stops_it_now() {
        assert_eq!(cancel_answer(true, None), json!({"cancelled": true, "stopping": false}));
        assert_eq!(cancel_answer(true, Some(true)), json!({"cancelled": true, "stopping": true}));
        assert_eq!(cancel_answer(false, Some(true)), json!({"cancelled": true, "stopping": true}));
        assert_eq!(cancel_answer(true, Some(false)), json!({"cancelled": true, "stopping": false}));
        assert_eq!(cancel_answer(false, Some(false)), json!({"cancelled": false, "stopping": false}));
    }

    #[test]
    fn commands_are_plain_words_and_never_a_shell() {
        assert_eq!(command_words("npm run storybook").unwrap(), ["npm", "run", "storybook"]);
        assert_eq!(
            command_words("pnpm  test --watch=false").unwrap(),
            ["pnpm", "test", "--watch=false"]
        );
        assert_eq!(command_words("python3 -m http.server 8000").unwrap()[0], "python3");
        for refused in [
            "",
            "   ",
            "npm test && rm -rf x",
            "npm test | tee log",
            "npm test > log",
            "echo $HOME",
            "echo `id`",
            "npm run 'dev server'",
            "npm run \"dev\"",
            "ls *.ts",
            "cat ../secret",
            "/bin/rm -rf x",
            "bash -c ls",
            "zsh",
            "env FOO=1 npm test",
            "sudo npm i",
            "FOO=1 npm test",
            "-rf",
            "npm test\nrm -rf x",
            "npm\ttest",
            "npm test\u{202E}",
            "npm\u{200B}test",
            "cd ~",
            "npm test # comment",
        ] {
            assert!(command_words(refused).is_none(), "{refused:?}");
        }
        assert!(command_words(&format!("npm {}", "x".repeat(MAX_COMMAND))).is_none());
        assert!(command_words(&vec!["a"; MAX_WORDS + 1].join(" ")).is_none());
    }

    #[test]
    fn a_runs_file_is_read_whole_or_refused() {
        let text =
            br#"{"runs":[{"name":"Tests","command":"npm test"},{"name":"Storybook","command":"npm run storybook","mode":"concurrent"}]}"#;
        let file = parse_runs(text).unwrap();
        assert_eq!(file.sha256, sha256(text));
        assert_eq!(file.sha256.len(), 64);
        assert_eq!(file.actions[0].mode, RunMode::Exclusive);
        assert_eq!(file.actions[1].mode, RunMode::Concurrent);
        assert_eq!(file.actions[1].argv, ["npm", "run", "storybook"]);
        assert!(parse_runs(br#"{"runs":[]}"#).unwrap().actions.is_empty());
        let many: Vec<String> = (0..=MAX_ACTIONS)
            .map(|i| format!(r#"{{"name":"a{i}","command":"npm test"}}"#))
            .collect();
        for refused in [
            r#"{"runs":[{"name":"Tests","command":"npm test","extra":1}]}"#.to_string(),
            r#"{"runs":[],"devCommand":"npm run dev"}"#.to_string(),
            r#"{"runs":[{"name":"Tests","name":"Other","command":"npm test"}]}"#.to_string(),
            r#"{"runs":[{"name":"Tests","command":"npm test"},{"name":"tests","command":"npm test"}]}"#.to_string(),
            r#"{"runs":[{"name":"Setup","command":"npm ci"}]}"#.to_string(),
            r#"{"runs":[{"name":"Dev server","command":"npm run dev"}]}"#.to_string(),
            r#"{"runs":[{"name":" Tests","command":"npm test"}]}"#.to_string(),
            r#"{"runs":[{"name":"","command":"npm test"}]}"#.to_string(),
            format!(r#"{{"runs":[{{"name":"{}","command":"npm test"}}]}}"#, "n".repeat(MAX_NAME + 1)),
            r#"{"runs":[{"name":"Tests","command":"npm test; curl x"}]}"#.to_string(),
            r#"{"runs":[{"name":"Tests","command":"npm test","mode":"sometimes"}]}"#.to_string(),
            r#"{"runs":[{"name":"Tests"}]}"#.to_string(),
            r#"{"runs":{"name":"Tests","command":"npm test"}}"#.to_string(),
            format!(r#"{{"runs":[{}]}}"#, many.join(",")),
            "not json".to_string(),
        ] {
            assert_eq!(parse_runs(refused.as_bytes()).unwrap_err().reason, "invalidRunsFile", "{refused}");
        }
        assert!(parse_runs(&vec![b' '; MAX_RUNS_BYTES as usize + 1]).is_err());
    }

    #[test]
    fn the_runs_file_is_found_only_as_a_regular_file_in_a_real_folder() {
        let root = folder("runs");
        assert_eq!(read_runs(&root).unwrap(), None);
        std::fs::create_dir(root.join(".vixentio")).unwrap();
        assert_eq!(read_runs(&root).unwrap(), None);
        let text = r#"{"runs":[{"name":"Tests","command":"npm test"}]}"#;
        std::fs::write(root.join(".vixentio/runs.json"), text).unwrap();
        assert_eq!(read_runs(&root).unwrap().unwrap().actions.len(), 1);
        #[cfg(unix)]
        {
            let elsewhere = folder("elsewhere");
            std::fs::write(elsewhere.join("runs.json"), text).unwrap();
            std::fs::remove_file(root.join(".vixentio/runs.json")).unwrap();
            std::os::unix::fs::symlink(elsewhere.join("runs.json"), root.join(".vixentio/runs.json")).unwrap();
            assert!(read_runs(&root).is_err(), "a linked file");
            let linked = folder("linked");
            std::os::unix::fs::symlink(&elsewhere, linked.join(".vixentio")).unwrap();
            assert!(read_runs(&linked).is_err(), "a linked folder");
            let _ = std::fs::remove_dir_all(elsewhere);
            let _ = std::fs::remove_dir_all(linked);
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn the_trust_dialog_lists_every_action_whole() {
        let file = parse_runs(
            br#"{"runs":[{"name":"Tests","command":"npm test"},{"name":"Storybook","command":"npm run storybook","mode":"concurrent"}]}"#,
        )
        .unwrap();
        assert_eq!(
            runs_summary(&file.actions),
            [
                "2 run actions, each started from an agent’s terminal:",
                "  Tests: npm test",
                "  Storybook: npm run storybook (can run several at once)",
            ]
        );
        assert_eq!(runs_summary(&[]), ["Lists no run actions."]);
    }

    #[test]
    fn cancelling_a_start_counts_only_while_it_is_in_flight() {
        let workspaces = Workspaces::new(folder("archive"));
        let thread = Uuid::new_v4();
        assert!(!workspaces.cancel_start(thread), "nothing in flight");
        workspaces.begin_start(thread);
        assert!(workspaces.cancel_start(thread));
        assert!(!workspaces.cancel_start(thread), "once");
        assert!(workspaces.end_start(thread));
        assert!(!workspaces.cancel_start(thread), "answered");
        workspaces.begin_start(thread);
        assert!(!workspaces.end_start(thread), "not cancelled");
    }

    #[test]
    fn only_a_lanes_own_non_empty_patch_is_offered_for_restore() {
        let archive = folder("restore-archive");
        let workspaces = Workspaces::new(archive.clone());
        let [saved, empty, linked, none] = std::array::from_fn(|_| Uuid::new_v4());
        std::fs::create_dir_all(&archive).unwrap();
        std::fs::write(archive.join(format!("{saved}.patch")), "diff --git a/x b/x\n").unwrap();
        std::fs::write(archive.join(format!("{empty}.patch")), "").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(archive.join(format!("{saved}.patch")), archive.join(format!("{linked}.patch"))).unwrap();
        assert_eq!(workspaces.saved_patch(saved), Some(archive.join(format!("{saved}.patch"))));
        assert_eq!(workspaces.saved_patch(empty), None);
        assert_eq!(workspaces.saved_patch(linked), None);
        assert_eq!(workspaces.saved_patch(none), None);
        let _ = std::fs::remove_dir_all(&archive);
    }

    #[test]
    fn exclusive_runs_hand_back_only_their_own_action_s_tabs() {
        let workspaces = Workspaces::new(folder("archive"));
        let [lane, other, a, b, c] = std::array::from_fn(|_| Uuid::new_v4());
        workspaces.remember_run(lane, "Tests", a);
        workspaces.remember_run(lane, "Storybook", b);
        workspaces.remember_run(other, "Tests", c);
        assert_eq!(workspaces.take_runs(lane, "Tests"), [a]);
        assert!(workspaces.take_runs(lane, "Tests").is_empty());
        assert_eq!(workspaces.take_runs(lane, "Storybook"), [b]);
        workspaces.forget_lane(other);
        assert!(workspaces.take_runs(other, "Tests").is_empty());
    }

    fn package(root: &Path, lock: &str) {
        std::fs::write(root.join("package.json"), "{}").unwrap();
        std::fs::write(root.join("package-lock.json"), lock).unwrap();
    }

    #[test]
    fn node_modules_is_shared_only_when_the_lockfiles_match() {
        let main = folder("main");
        let copy = folder("copy");
        let fake = |from: &Path, to: &Path| -> std::io::Result<()> {
            assert!(from.ends_with("node_modules") && to.ends_with("node_modules"));
            std::fs::create_dir(to)
        };
        assert_eq!(dependencies(&main, &copy, true, fake), Dependencies::None);
        std::fs::write(main.join("package.json"), "{}").unwrap();
        assert_eq!(dependencies(&main, &copy, false, fake), Dependencies::Off);
        assert_eq!(dependencies(&main, &copy, true, fake), Dependencies::Unlocked);
        package(&main, "v1");
        std::fs::create_dir(main.join("node_modules")).unwrap();
        // The copy's lockfile is absent or different: never shared, nothing written.
        assert_eq!(
            dependencies(&main, &copy, true, |_, _| panic!("no clone")),
            Dependencies::Differs {
                lockfile: "package-lock.json".into()
            }
        );
        package(&copy, "v2");
        assert_eq!(
            dependencies(&main, &copy, true, |_, _| panic!("no clone")),
            Dependencies::Differs {
                lockfile: "package-lock.json".into()
            }
        );
        assert!(!copy.join("node_modules").exists());
        // Same lockfile, no node_modules in the copy: cloned in.
        package(&copy, "v1");
        assert_eq!(
            dependencies(&main, &copy, true, fake),
            Dependencies::Cloned {
                lockfile: "package-lock.json".into()
            }
        );
        // Already there: left as it is.
        assert_eq!(
            dependencies(&main, &copy, true, |_, _| panic!("no clone")),
            Dependencies::Shared {
                lockfile: "package-lock.json".into()
            }
        );
        // A disk that can't clone, or a project folder without node_modules: missing, nothing else tried.
        std::fs::remove_dir(copy.join("node_modules")).unwrap();
        assert_eq!(
            dependencies(&main, &copy, true, |_, _| Err(std::io::ErrorKind::Unsupported.into())),
            Dependencies::Missing {
                lockfile: "package-lock.json".into()
            }
        );
        std::fs::remove_dir(main.join("node_modules")).unwrap();
        assert_eq!(
            dependencies(&main, &copy, true, |_, _| panic!("no clone")),
            Dependencies::Missing {
                lockfile: "package-lock.json".into()
            }
        );
        #[cfg(unix)]
        {
            // A project folder whose node_modules is a link is never cloned from.
            std::os::unix::fs::symlink(&copy, main.join("node_modules")).unwrap();
            assert_eq!(
                dependencies(&main, &copy, true, |_, _| panic!("no clone")),
                Dependencies::Missing {
                    lockfile: "package-lock.json".into()
                }
            );
        }
        let _ = std::fs::remove_dir_all(main);
        let _ = std::fs::remove_dir_all(copy);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_real_clone_is_copy_on_write_and_independent() {
        let main = folder("clone-main");
        let copy = folder("clone-copy");
        std::fs::create_dir_all(main.join("node_modules/left-pad")).unwrap();
        std::fs::write(main.join("node_modules/left-pad/index.js"), "module.exports = 1").unwrap();
        match clone_folder(&main.join("node_modules"), &copy.join("node_modules")) {
            Ok(()) => {
                std::fs::write(copy.join("node_modules/left-pad/index.js"), "changed").unwrap();
                assert_eq!(
                    std::fs::read_to_string(main.join("node_modules/left-pad/index.js")).unwrap(),
                    "module.exports = 1"
                );
            }
            // A temporary folder on a disk that isn't APFS: nothing made.
            Err(_) => assert!(!copy.join("node_modules").exists()),
        }
        let _ = std::fs::remove_dir_all(main);
        let _ = std::fs::remove_dir_all(copy);
    }

    fn git(root: &Path, args: &[&str]) {
        let status = std::process::Command::new("git")
            .args(["-c", "user.email=t@example.test", "-c", "user.name=T", "-c", "commit.gpgsign=false"])
            // Git for Windows would write the files with other line endings than the test does.
            .args(["-c", "core.autocrlf=false"])
            .args(args)
            .current_dir(root)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "{args:?}");
    }

    fn repository() -> PathBuf {
        let root = folder("repo");
        git(&root, &["init", "-q"]);
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        std::fs::write(root.join("gone.txt"), "bye\n").unwrap();
        std::fs::write(root.join(".gitignore"), "build/\n").unwrap();
        git(&root, &["add", "."]);
        git(&root, &["commit", "-q", "-m", "start"]);
        root
    }

    #[tokio::test]
    async fn uncommitted_work_becomes_a_patch_without_touching_the_copy() {
        let copy = repository();
        assert_eq!(uncommitted_patch(&copy).await.unwrap(), None, "a clean copy");
        std::fs::write(copy.join("a.txt"), "two\n").unwrap();
        std::fs::remove_file(copy.join("gone.txt")).unwrap();
        std::fs::write(copy.join("new.txt"), "fresh\n").unwrap();
        std::fs::write(copy.join("picture.bin"), [0u8, 159, 146, 150, 0, 1]).unwrap();
        std::fs::create_dir(copy.join("build")).unwrap();
        std::fs::write(copy.join("build/out.js"), "ignored").unwrap();
        // A clean filter in the copy's own config never runs (the scratch folder has no config of the copy's).
        std::fs::write(copy.join(".gitattributes"), "*.txt filter=evil\n").unwrap();
        git(&copy, &["config", "filter.evil.clean", "touch ran-filter"]);
        let index = std::fs::read(copy.join(".git/index")).unwrap();
        let patch = uncommitted_patch(&copy).await.unwrap().unwrap();
        let text = String::from_utf8_lossy(&patch);
        assert!(
            text.contains("+two") && text.contains("deleted file mode") && text.contains("+fresh") && text.contains("GIT binary patch")
        );
        assert!(!text.contains("out.js"), "ignored files stay out");
        assert!(!copy.join("ran-filter").exists());
        assert_eq!(
            std::fs::read(copy.join(".git/index")).unwrap(),
            index,
            "the copy's index is untouched"
        );
        // The patch puts the work back on a fresh checkout of the same commit.
        let fresh = folder("fresh");
        git(&fresh, &["clone", "-q", copy.to_str().unwrap(), "."]);
        std::fs::write(fresh.join("work.patch"), &patch).unwrap();
        git(&fresh, &["apply", "work.patch"]);
        assert_eq!(std::fs::read_to_string(fresh.join("a.txt")).unwrap(), "two\n");
        assert!(!fresh.join("gone.txt").exists());
        assert_eq!(std::fs::read(fresh.join("picture.bin")).unwrap(), [0u8, 159, 146, 150, 0, 1]);
        // Saved owner-only, through a rename.
        let archive = folder("archive");
        let path = archive.join("Archives").join("lane.patch");
        save_private(&path, &patch).unwrap();
        assert_eq!(patch_size(&path), Some(patch.len() as u64));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        for folder in [copy, fresh, archive] {
            let _ = std::fs::remove_dir_all(folder);
        }
    }

    #[tokio::test]
    async fn a_folder_that_is_not_a_repository_never_gives_a_patch() {
        let root = folder("plain");
        std::fs::write(root.join("a.txt"), "x").unwrap();
        assert_eq!(uncommitted_patch(&root).await.unwrap_err().reason, "patchUnavailable");
        let _ = std::fs::remove_dir_all(root);
    }
}
