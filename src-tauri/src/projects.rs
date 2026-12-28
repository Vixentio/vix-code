//! The folders the person chose for agents to work on. A folder joins only through the native folder dialog (the
//! webview can't name a path), and the engine is only ever given a root from this list. Kept in the app's settings
//! file; no secrets in it.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};

use crate::host::HostSettings;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use uuid::Uuid;

use crate::failure::Failure;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Project {
    pub id: Uuid,
    pub name: String,
    pub root: PathBuf,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Settings {
    #[serde(default)]
    projects: Vec<Project>,
    #[serde(default)]
    environment_trust: HashMap<Uuid, String>,
    #[serde(default, deserialize_with = "load_host")]
    host: HostSettings,
    #[serde(default, skip_serializing_if = "Confirmed::is_empty", deserialize_with = "load_confirmed")]
    confirmed: Confirmed,
    #[serde(
        default,
        skip_serializing_if = "RunWithoutAsking::is_default",
        deserialize_with = "load_run_without_asking"
    )]
    run_without_asking: RunWithoutAsking,
    /// The person's groups of projects (the sidebar's and New request's view; nothing else reads them). A file without
    /// this section has none, and with none the section isn't written, so an older build reads the file as before.
    #[serde(default, skip_serializing_if = "Vec::is_empty", deserialize_with = "load_groups")]
    project_groups: Vec<ProjectGroup>,
    /// The latest trusted digest of each project's run actions (`.vixentio/runs.json`, workspaces.rs), as
    /// `environment_trust` is for its project file. Absent in an older file: nothing is trusted.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    runs_trust: HashMap<Uuid, String>,
    /// Projects whose new lanes don't share the project folder's `node_modules` (workspaces.rs). Sharing is on unless
    /// the person turned it off: it is a copy-on-write clone, made only when the lockfiles match.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    dependencies_off: BTreeSet<Uuid>,
    /// Folders agents get (lane_folders.rs): the only ones a new lane's copy of the project holds. Absent: all of them.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    lane_folders: BTreeMap<Uuid, Vec<String>>,
    /// Archived requests on this computer (workspaces.rs): how long a kept copy waits before it's removed.
    #[serde(
        default,
        skip_serializing_if = "WorkspaceSettings::is_default",
        deserialize_with = "load_workspaces"
    )]
    workspaces: WorkspaceSettings,
    /// Where the person last put a new project (new_project.rs). Absent: the usual place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    new_project_parent: Option<PathBuf>,
    /// The GitHub repository (`owner/name`) being made for a project, until its commits are there, so trying again goes
    /// on with that one (new_project.rs).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    github_started: BTreeMap<Uuid, String>,
    /// Projects the person took out of Vix Code, the latest last. What's kept under their ids stays (their settings above,
    /// their variables, their conversations), and a folder that's added again gets its old id, so all of it is its own
    /// again. Only `erase` forgets one. Absent in an older file: none.
    #[serde(default, skip_serializing_if = "Vec::is_empty", deserialize_with = "load_removed")]
    removed: Vec<Project>,
}

impl Settings {
    /// Whether the project is in Vix Code now.
    fn has(&self, id: Uuid) -> bool {
        self.projects.iter().any(|p| p.id == id)
    }

    /// What the person allowed the project to run without asking ends with its place in Vix Code.
    fn revoke(&mut self, id: Uuid) {
        self.environment_trust.remove(&id);
        self.runs_trust.remove(&id);
        self.confirmed.bypass.remove(&id);
    }

    fn tidy(&mut self) {
        let groups = std::mem::take(&mut self.project_groups);
        self.project_groups = tidy_groups(groups, self.projects.iter().chain(&self.removed));
    }

    /// The groups with the projects that are in Vix Code now; one that has none isn't shown.
    fn shown_groups(&self) -> Vec<ProjectGroup> {
        let shown = self.project_groups.iter().cloned().map(|mut group| {
            group.projects.retain(|id| self.has(*id));
            group
        });
        shown.filter(|group| !group.projects.is_empty()).collect()
    }
}

// A damaged section remembers nothing; the rest of the file survives.
fn load_removed<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Vec<Project>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

/// How archived requests are kept on this computer. A file without this section has the defaults.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSettings {
    /// Days an archived request's copies are kept before they're removed (their changes are saved as a patch first).
    pub archive_days: u32,
    /// Archive a request once its pull request has merged.
    pub archive_on_merge: bool,
}

pub(crate) const ARCHIVE_DAYS: std::ops::RangeInclusive<u32> = 1..=90;

impl Default for WorkspaceSettings {
    fn default() -> Self {
        WorkspaceSettings {
            archive_days: 7,
            archive_on_merge: false,
        }
    }
}

impl WorkspaceSettings {
    fn is_default(&self) -> bool {
        *self == WorkspaceSettings::default()
    }
}

// A damaged section reads as the defaults; the rest of the file survives.
fn load_workspaces<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<WorkspaceSettings, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value::<WorkspaceSettings>(value)
        .ok()
        .filter(|s| ARCHIVE_DAYS.contains(&s.archive_days))
        .unwrap_or_default())
}

/// A group of projects, such as "Vixentio" holding the app's folder and the website's: only how the sidebar and New
/// request arrange this computer's projects. Each project is an ordinary registered folder in at most one group; a group
/// with no projects isn't kept. Never sent anywhere and never a permission.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectGroup {
    pub id: Uuid,
    pub name: String,
    /// In the order the group shows them.
    pub projects: Vec<Uuid>,
}

const MAX_GROUPS: usize = 100;
/// A group's name, in characters.
const MAX_GROUP_NAME: usize = 60;

/// A group's name as kept: trimmed, 1 to 60 characters, no control characters (a tab or line break).
fn group_name(name: &str) -> Option<String> {
    let name = name.trim();
    let length = name.chars().count();
    (length > 0 && length <= MAX_GROUP_NAME && !name.chars().any(char::is_control)).then(|| name.to_owned())
}

/// Groups as they are kept: only projects Vix Code knows (`known`: a removed one keeps its place), each in the first group
/// that names it, no group without one, no repeated id, well-formed names, at most `MAX_GROUPS`. Run on load and after
/// every change, so a hand-edited or older file can never show a project twice or a group of nothing.
fn tidy_groups<'a>(groups: Vec<ProjectGroup>, known: impl Iterator<Item = &'a Project>) -> Vec<ProjectGroup> {
    let known: BTreeSet<Uuid> = known.map(|p| p.id).collect();
    let mut placed = BTreeSet::new();
    let mut ids = BTreeSet::new();
    let mut kept = Vec::new();
    for group in groups {
        let Some(name) = group_name(&group.name) else { continue };
        if kept.len() == MAX_GROUPS || !ids.insert(group.id) {
            continue;
        }
        let members: Vec<Uuid> = group
            .projects
            .into_iter()
            .filter(|id| known.contains(id) && placed.insert(*id))
            .collect();
        if !members.is_empty() {
            kept.push(ProjectGroup {
                id: group.id,
                name,
                projects: members,
            });
        }
    }
    kept
}

// Each group that reads is kept; a damaged one (or a damaged section) is left out, and the projects always survive.
fn load_groups<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Vec<ProjectGroup>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    let items = match value {
        serde_json::Value::Array(items) => items,
        _ => Vec::new(),
    };
    Ok(items.into_iter().filter_map(|item| serde_json::from_value(item).ok()).collect())
}

/// Run without asking (the owner's request of 2026-12-19): one switch under which this computer's own agents start in
/// Bypass Permissions by default and the per-project Bypass question isn't asked, and the projects and agents the
/// person took out of it. Turning it on is a native yes (`confirm.rs`), every time it goes from off to on; turning it
/// off, or taking a project or an agent out, never asks. Hosting, team requests, bots and cloud runs don't read it.
/// A file without this section, or with a damaged one, has it off.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunWithoutAsking {
    #[serde(default)]
    pub on: bool,
    /// Projects with their own default for new requests: they ask as if the switch were off.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub projects: BTreeMap<Uuid, Override>,
    /// Agents (the engine's ids) with their own default, the same way.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub agents: BTreeMap<String, Override>,
}

impl RunWithoutAsking {
    fn is_default(&self) -> bool {
        *self == RunWithoutAsking::default()
    }

    fn valid(&self) -> bool {
        self.projects.len() <= MAX_OVERRIDES
            && self.agents.len() <= MAX_OVERRIDES
            && self.agents.keys().all(|agent| crate::agents::is_agent_id(agent))
            && !self.agents.values().any(|value| *value == Override::BypassPermissions)
    }
}

/// A project's or an agent's own default for new requests, instead of following the switch. An agent's only ever asks
/// more; a project's can be Never ask (the owner's decision of 2026-12-21), set only after the native yes (`confirm.rs`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Override {
    AlwaysAsk,
    Auto,
    BypassPermissions,
}

/// What an override is set on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum OverrideTarget {
    Project(Uuid),
    Agent(String),
}

const MAX_OVERRIDES: usize = 200;

/// Native confirmations the person gave that are remembered across launches (`confirm.rs`, the owner's decision of
/// 2026-12-18). Only Rust writes them, right after the dialog's allow button; no command of the webview's sets, lists
/// or clears one. A file without this section, or with a damaged one, remembers nothing, so everything asks again.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Confirmed {
    /// Per account (its user id) on this computer: hosting and that account's answers per team.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    accounts: BTreeMap<Uuid, AccountConfirmed>,
    /// Projects whose local lanes may start in Bypass Permissions without asking.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    bypass: BTreeSet<Uuid>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct AccountConfirmed {
    #[serde(default)]
    hosting: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    teams: BTreeMap<Uuid, BTreeSet<TeamGrant>>,
}

impl Confirmed {
    fn is_empty(&self) -> bool {
        self.accounts.is_empty() && self.bypass.is_empty()
    }
}

/// What a person allowed for one team, each asked once.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TeamGrant {
    /// The hosting policy accepts requests without asking (every editor, or chosen people).
    AcceptWithoutAsking,
    /// The hosting policy lets hosted runs use Bypass Permissions.
    HostedBypass,
    /// More people may ask this computer to run the team's requests (`hostSharingSet`).
    WhoMayAsk,
}

/// One remembered confirmation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Remembered {
    /// Turning hosting on (or taking it over from the bridge) for this account on this computer.
    Hosting {
        account: Uuid,
    },
    Team {
        account: Uuid,
        team: Uuid,
        grant: TeamGrant,
    },
    /// A local lane in Bypass Permissions in this project.
    LocalBypass {
        project: Uuid,
    },
}

fn load_confirmed<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Confirmed, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

fn load_run_without_asking<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<RunWithoutAsking, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value::<RunWithoutAsking>(value)
        .ok()
        .filter(RunWithoutAsking::valid)
        .unwrap_or_default())
}

// A damaged hosting section must neither enable a lease nor discard the person's chosen folders.
fn load_host<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<HostSettings, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value::<HostSettings>(value)
        .ok()
        .and_then(|mut host| host.validate().ok().map(|_| host))
        .unwrap_or_default())
}

const MAX_SETTINGS_BYTES: usize = 4 * 1024 * 1024;

pub struct Projects {
    file: PathBuf,
    settings: Mutex<Settings>,
}

/// A folder agents can work in: an existing directory that holds its own git repository (`.git` a folder). A linked
/// worktree (`.git` a file) is refused: the engine copies the repository itself and never writes into the person's.
pub fn validate_folder(path: &Path) -> Result<PathBuf, Failure> {
    // On Windows, std's canonical form is a verbatim path (`\\?\C:\…`); dunce gives the ordinary `C:\…` one.
    let root = dunce::canonicalize(path).map_err(|_| Failure::new("folderMissing", "That folder isn't there."))?;
    if !root.is_dir() {
        return Err(Failure::new("folderMissing", "That isn't a folder."));
    }
    let git = root.join(".git");
    if git.is_file() {
        return Err(Failure::new(
            "linkedWorktree",
            "That folder is a linked git worktree. Choose the repository's main folder.",
        ));
    }
    if !git.is_dir() {
        return Err(Failure::new("notARepository", "Choose a folder that is a git repository."));
    }
    Ok(root)
}

/// The folder of requests with no project: a repository Vix Code makes in its own data folder, with one commit, so a
/// request there works in its own copy like any other. Made once; one that's there is left as it is.
pub(crate) async fn make_scratch(folder: &Path) -> Result<(), Failure> {
    let failed = |_: Failure| Failure::new("scratchUnavailable", "Couldn’t make the scratch folder.");
    let written = |_: std::io::Error| Failure::new("scratchUnavailable", "Couldn’t make the scratch folder.");
    let git = |args: &'static [&'static str]| crate::base_diff::run(crate::base_diff::git(folder), args, 4096);
    if folder.join(".git").is_dir() && git(&["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).await.is_ok() {
        return Ok(());
    }
    std::fs::create_dir_all(folder).map_err(written)?;
    std::fs::write(
        folder.join("README.md"),
        "# Scratch\n\nVix Code made this folder for requests with no project. Each one works in its own copy, so nothing here changes.\n",
    )
    .map_err(written)?;
    git(&["init", "--quiet", "--initial-branch=main"]).await.map_err(failed)?;
    git(&["add", "README.md"]).await.map_err(failed)?;
    git(&[
        "-c",
        "user.name=Vix Code",
        "-c",
        "user.email=scratch@localhost",
        "-c",
        "commit.gpgSign=false",
        "commit",
        "--quiet",
        "--message=Scratch",
    ])
    .await
    .map_err(failed)?;
    Ok(())
}

impl Projects {
    pub fn load(file: PathBuf) -> Self {
        use std::io::Read;
        let mut settings: Settings = std::fs::File::open(&file)
            .ok()
            .and_then(|input| serde_json::from_reader(input.take(MAX_SETTINGS_BYTES as u64)).ok())
            .unwrap_or_default();
        settings.tidy();
        Projects {
            file,
            settings: Mutex::new(settings),
        }
    }

    pub async fn list(&self) -> Vec<Project> {
        self.settings.lock().unwrap().projects.clone()
    }

    pub async fn get(&self, id: Uuid) -> Option<Project> {
        self.settings.lock().unwrap().projects.iter().find(|p| p.id == id).cloned()
    }

    /// The same, for a caller that can't wait (a project's terminal, terminal_page.rs).
    pub(crate) fn registered(&self, id: Uuid) -> Option<Project> {
        self.settings.lock().unwrap().projects.iter().find(|p| p.id == id).cloned()
    }

    pub(crate) fn approved_file(&self, id: Uuid) -> Option<String> {
        self.settings.lock().unwrap().environment_trust.get(&id).cloned()
    }

    /// The caller has matched the digest to the engine's inspection and obtained native consent.
    pub(crate) fn approve_file(&self, id: Uuid, digest: &str) -> Result<(), Failure> {
        if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(Failure::invalid("Invalid project file digest."));
        }
        let mut settings = self.settings.lock().unwrap();
        if !settings.projects.iter().any(|p| p.id == id) {
            return Err(Failure::new("projectMissing", "That project isn't in Vix Code any more."));
        }
        let mut next = settings.clone();
        next.environment_trust.insert(id, digest.to_owned());
        self.save(&next)?;
        *settings = next;
        Ok(())
    }

    pub(crate) fn approved_runs(&self, id: Uuid) -> Option<String> {
        self.settings.lock().unwrap().runs_trust.get(&id).cloned()
    }

    /// The caller has matched the digest to the file it read and obtained native consent.
    pub(crate) fn approve_runs(&self, id: Uuid, digest: &str) -> Result<(), Failure> {
        if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(Failure::invalid("Invalid run actions digest."));
        }
        self.change(id, |next| {
            next.runs_trust.insert(id, digest.to_owned());
        })
    }

    pub(crate) fn shares_dependencies(&self, id: Uuid) -> bool {
        !self.settings.lock().unwrap().dependencies_off.contains(&id)
    }

    pub(crate) fn set_shares_dependencies(&self, id: Uuid, on: bool) -> Result<(), Failure> {
        self.change(id, |next| {
            if on {
                next.dependencies_off.remove(&id);
            } else {
                next.dependencies_off.insert(id);
            }
        })
    }

    pub(crate) fn dependencies_off(&self) -> Vec<Uuid> {
        self.settings.lock().unwrap().dependencies_off.iter().copied().collect()
    }

    /// The folders a new lane's copy of the project holds; none means the whole project.
    pub(crate) fn lane_folders(&self, id: Uuid) -> Vec<String> {
        self.settings.lock().unwrap().lane_folders.get(&id).cloned().unwrap_or_default()
    }

    pub(crate) fn all_lane_folders(&self) -> BTreeMap<Uuid, Vec<String>> {
        self.settings.lock().unwrap().lane_folders.clone()
    }

    /// `folders` as `lane_folders::checked` answered them.
    pub(crate) fn set_lane_folders(&self, id: Uuid, folders: Vec<String>) -> Result<(), Failure> {
        self.change(id, |next| {
            if folders.is_empty() {
                next.lane_folders.remove(&id);
            } else {
                next.lane_folders.insert(id, folders);
            }
        })
    }

    pub(crate) fn workspaces(&self) -> WorkspaceSettings {
        self.settings.lock().unwrap().workspaces
    }

    pub(crate) fn set_workspaces(&self, value: WorkspaceSettings) -> Result<(), Failure> {
        if !ARCHIVE_DAYS.contains(&value.archive_days) {
            return Err(Failure::invalid("Keep archived copies for 1 to 90 days."));
        }
        let mut settings = self.settings.lock().unwrap();
        let mut next = settings.clone();
        next.workspaces = value;
        self.save(&next)?;
        *settings = next;
        Ok(())
    }

    /// A change to one registered project's settings, saved whole.
    fn change(&self, id: Uuid, edit: impl FnOnce(&mut Settings)) -> Result<(), Failure> {
        let mut settings = self.settings.lock().unwrap();
        if !settings.projects.iter().any(|p| p.id == id) {
            return Err(Failure::new("projectMissing", "That project isn't in Vix Code any more."));
        }
        let mut next = settings.clone();
        edit(&mut next);
        self.save(&next)?;
        *settings = next;
        Ok(())
    }

    pub(crate) fn new_project_parent(&self) -> Option<PathBuf> {
        self.settings.lock().unwrap().new_project_parent.clone()
    }

    /// The person chose it in the native folder dialog.
    pub(crate) fn set_new_project_parent(&self, folder: &Path) -> Result<(), Failure> {
        let mut settings = self.settings.lock().unwrap();
        let mut next = settings.clone();
        next.new_project_parent = Some(folder.to_owned());
        self.save(&next)?;
        *settings = next;
        Ok(())
    }

    pub(crate) fn github_started(&self, id: Uuid) -> Option<String> {
        self.settings.lock().unwrap().github_started.get(&id).cloned()
    }

    pub(crate) fn set_github_started(&self, id: Uuid, repository: Option<&str>) -> Result<(), Failure> {
        self.change(id, |next| {
            match repository {
                Some(repository) => next.github_started.insert(id, repository.to_owned()),
                None => next.github_started.remove(&id),
            };
        })
    }

    /// Whether the person already allowed this, in this or an earlier launch.
    pub(crate) fn remembers(&self, what: Remembered) -> bool {
        let settings = self.settings.lock().unwrap();
        let confirmed = &settings.confirmed;
        match what {
            Remembered::Hosting { account } => confirmed.accounts.get(&account).is_some_and(|a| a.hosting),
            Remembered::Team { account, team, grant } => confirmed
                .accounts
                .get(&account)
                .and_then(|a| a.teams.get(&team))
                .is_some_and(|grants| grants.contains(&grant)),
            Remembered::LocalBypass { project } => confirmed.bypass.contains(&project),
        }
    }

    /// Remembers what the person just allowed. Only `confirm.rs` calls this, after the native dialog's allow button.
    /// A project that isn't in Vix Code (any more) is refused, so nothing is kept for it.
    pub(crate) fn remember(&self, what: Remembered) -> Result<(), Failure> {
        let mut settings = self.settings.lock().unwrap();
        let mut next = settings.clone();
        match what {
            Remembered::Hosting { account } => next.confirmed.accounts.entry(account).or_default().hosting = true,
            Remembered::Team { account, team, grant } => {
                next.confirmed
                    .accounts
                    .entry(account)
                    .or_default()
                    .teams
                    .entry(team)
                    .or_default()
                    .insert(grant);
            }
            Remembered::LocalBypass { project } => {
                if !next.projects.iter().any(|p| p.id == project) {
                    return Err(Failure::new("projectMissing", "That project isn't in Vix Code any more."));
                }
                next.confirmed.bypass.insert(project);
            }
        }
        if next.confirmed == settings.confirmed {
            return Ok(());
        }
        self.save(&next)?;
        *settings = next;
        Ok(())
    }

    pub(crate) fn run_without_asking(&self) -> RunWithoutAsking {
        self.settings.lock().unwrap().run_without_asking.clone()
    }

    /// Whether a local lane of `agent` in `project` starts in Bypass Permissions without its own question: the switch
    /// is on, the project is in Vix Code, the agent is known, and neither was taken out of it.
    pub(crate) fn runs_without_asking(&self, project: Uuid, agent: &str) -> bool {
        let settings = self.settings.lock().unwrap();
        let switch = &settings.run_without_asking;
        switch.on
            && crate::agents::is_agent_id(agent)
            && settings.projects.iter().any(|p| p.id == project)
            && !switch.projects.contains_key(&project)
            && !switch.agents.contains_key(agent)
    }

    /// Turns the switch on or off. Only `confirm.rs` calls this, and turns it on only after the native dialog's yes.
    pub(crate) fn set_run_without_asking(&self, on: bool) -> Result<(), Failure> {
        self.edit_run_without_asking(|switch| {
            switch.on = on;
            Ok(())
        })
    }

    /// Sets a project's or an agent's own default (None: it follows the switch again). A project must be in Vix Code
    /// and an agent id well formed.
    pub(crate) fn set_override(&self, target: &OverrideTarget, value: Option<Override>) -> Result<(), Failure> {
        let known = match target {
            OverrideTarget::Project(id) => self.settings.lock().unwrap().projects.iter().any(|p| p.id == *id),
            OverrideTarget::Agent(agent) => crate::agents::is_agent_id(agent),
        };
        if !known && value.is_some() {
            return Err(Failure::invalid("That project or agent isn't known."));
        }
        self.edit_run_without_asking(|switch| {
            match (target, value) {
                (OverrideTarget::Project(id), Some(value)) => {
                    switch.projects.insert(*id, value);
                }
                (OverrideTarget::Project(id), None) => {
                    switch.projects.remove(id);
                }
                (OverrideTarget::Agent(agent), Some(value)) => {
                    switch.agents.insert(agent.clone(), value);
                }
                (OverrideTarget::Agent(agent), None) => {
                    switch.agents.remove(agent);
                }
            }
            if switch.valid() {
                Ok(())
            } else {
                Err(Failure::invalid("That setting can't be kept."))
            }
        })
    }

    fn edit_run_without_asking(&self, edit: impl FnOnce(&mut RunWithoutAsking) -> Result<(), Failure>) -> Result<(), Failure> {
        let mut settings = self.settings.lock().unwrap();
        let mut next = settings.clone();
        edit(&mut next.run_without_asking)?;
        if next.run_without_asking == settings.run_without_asking {
            return Ok(());
        }
        self.save(&next)?;
        *settings = next;
        Ok(())
    }

    pub(crate) fn host(&self) -> HostSettings {
        self.settings.lock().unwrap().host.clone()
    }

    pub(crate) fn update_host(&self, edit: impl FnOnce(&mut HostSettings)) -> Result<(), Failure> {
        let mut settings = self.settings.lock().unwrap();
        let mut next = settings.clone();
        edit(&mut next.host);
        next.host.validate()?;
        self.save(&next)?;
        *settings = next;
        Ok(())
    }

    /// The projects the person took out of Vix Code, whose data is still kept.
    pub(crate) fn removed(&self) -> Vec<Project> {
        self.settings.lock().unwrap().removed.clone()
    }

    /// Adds a chosen folder (or answers the project it already is). One that was here before is the same project again.
    pub async fn add(&self, chosen: &Path) -> Result<Project, Failure> {
        let root = validate_folder(chosen)?;
        let mut settings = self.settings.lock().unwrap();
        let mut next = settings.clone();
        if let Some(existing) = next.projects.iter().find(|p| p.root == root) {
            return Ok(existing.clone());
        }
        let name = root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Project".into());
        let before = next.removed.iter().position(|p| p.root == root);
        let project = Project {
            id: before.map_or_else(Uuid::new_v4, |at| next.removed.remove(at).id),
            name,
            root,
        };
        next.projects.push(project.clone());
        self.save(&next)?;
        *settings = next;
        Ok(project)
    }

    /// Takes a project off the list. What's kept for it stays under its id, out of use until its folder is added again; what
    /// the person allowed it to run without asking doesn't, and is asked again then. Only this file changes: nothing in
    /// its folder is read or written.
    pub async fn remove(&self, id: Uuid) -> Result<(), Failure> {
        let mut settings = self.settings.lock().unwrap();
        let mut next = settings.clone();
        if let Some(at) = next.projects.iter().position(|p| p.id == id) {
            let project = next.projects.remove(at);
            next.removed.push(project);
        }
        next.revoke(id);
        self.save(&next)?;
        *settings = next;
        Ok(())
    }

    /// Forgets a project, listed or removed before, with every setting kept for it: its folder would be a new project if
    /// added again. The last step of Permanently Remove Project Data (erase_project.rs). Nothing in its folder is read or
    /// written.
    pub(crate) fn erase(&self, id: Uuid) -> Result<(), Failure> {
        let mut settings = self.settings.lock().unwrap();
        let mut next = settings.clone();
        next.projects.retain(|p| p.id != id);
        next.removed.retain(|p| p.id != id);
        next.revoke(id);
        next.dependencies_off.remove(&id);
        next.lane_folders.remove(&id);
        next.github_started.remove(&id);
        next.run_without_asking.projects.remove(&id);
        next.tidy();
        self.save(&next)?;
        *settings = next;
        Ok(())
    }

    pub fn groups(&self) -> Vec<ProjectGroup> {
        self.settings.lock().unwrap().shown_groups()
    }

    /// Makes a group of these projects (each leaves the group it was in). It needs a name and at least one project.
    pub fn create_group(&self, name: &str, members: &[Uuid]) -> Result<Vec<ProjectGroup>, Failure> {
        let name = group_name(name).ok_or_else(name_refused)?;
        if members.is_empty() {
            return Err(Failure::invalid("A group holds at least one project."));
        }
        self.edit_groups(|settings| {
            known_projects(settings, members)?;
            if settings.project_groups.len() >= MAX_GROUPS {
                return Err(Failure::invalid("There are as many groups as Vix Code keeps."));
            }
            for group in &mut settings.project_groups {
                group.projects.retain(|id| !members.contains(id));
            }
            settings.project_groups.push(ProjectGroup {
                id: Uuid::new_v4(),
                name,
                projects: members.to_vec(),
            });
            Ok(())
        })
    }

    pub fn rename_group(&self, id: Uuid, name: &str) -> Result<Vec<ProjectGroup>, Failure> {
        let name = group_name(name).ok_or_else(name_refused)?;
        self.edit_groups(|settings| {
            group_mut(settings, id)?.name = name;
            Ok(())
        })
    }

    /// Puts a project last in a group, or (None) in no group; it leaves the group it was in, which goes if that was its
    /// last project. Moving it into the group it is in changes nothing.
    pub fn move_to_group(&self, project: Uuid, group: Option<Uuid>) -> Result<Vec<ProjectGroup>, Failure> {
        self.edit_groups(|settings| {
            known_projects(settings, &[project])?;
            if let Some(id) = group {
                if group_mut(settings, id)?.projects.contains(&project) {
                    return Ok(());
                }
            }
            for each in &mut settings.project_groups {
                each.projects.retain(|member| *member != project);
            }
            if let Some(id) = group {
                group_mut(settings, id)?.projects.push(project);
            }
            Ok(())
        })
    }

    /// Takes a group away; its projects stay in Vix Code, in no group. No folder is touched.
    pub fn ungroup(&self, id: Uuid) -> Result<Vec<ProjectGroup>, Failure> {
        self.edit_groups(|settings| {
            group_mut(settings, id)?;
            settings.project_groups.retain(|group| group.id != id);
            Ok(())
        })
    }

    /// Changes the groups on a copy, tidies it and saves it whole; a refusal or a failed save leaves everything as it was.
    fn edit_groups(&self, edit: impl FnOnce(&mut Settings) -> Result<(), Failure>) -> Result<Vec<ProjectGroup>, Failure> {
        let mut settings = self.settings.lock().unwrap();
        let mut next = settings.clone();
        edit(&mut next)?;
        next.tidy();
        if next.project_groups != settings.project_groups {
            self.save(&next)?;
            *settings = next;
        }
        Ok(settings.shown_groups())
    }

    /// Written whole to a temporary file and renamed, so a crash never leaves half a file.
    fn save(&self, settings: &Settings) -> Result<(), Failure> {
        let failure = || Failure::new("storage", "Vix Code couldn't save its settings.");
        let data = serde_json::to_vec_pretty(settings).map_err(|_| failure())?;
        if data.len() > MAX_SETTINGS_BYTES {
            return Err(failure());
        }
        if let Some(folder) = self.file.parent() {
            std::fs::create_dir_all(folder).map_err(|_| failure())?;
        }
        let temporary = self.file.with_extension("json.tmp");
        std::fs::write(&temporary, data).map_err(|_| failure())?;
        std::fs::rename(&temporary, &self.file).map_err(|_| failure())
    }
}

fn name_refused() -> Failure {
    Failure::invalid("Name the group in 1 to 60 characters, on one line.")
}

fn known_projects(settings: &Settings, ids: &[Uuid]) -> Result<(), Failure> {
    if ids.iter().all(|id| settings.projects.iter().any(|p| p.id == *id)) {
        Ok(())
    } else {
        Err(Failure::new("projectMissing", "That project isn't in Vix Code any more."))
    }
}

fn group_mut(settings: &mut Settings, id: Uuid) -> Result<&mut ProjectGroup, Failure> {
    settings
        .project_groups
        .iter_mut()
        .find(|group| group.id == id)
        .ok_or_else(|| Failure::new("groupMissing", "That group isn't there any more."))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("vix-projects-{}-{name}", Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[tokio::test]
    async fn repositories_are_added_once_and_kept_across_loads() {
        let base = folder("base");
        let repository = base.join("acme");
        std::fs::create_dir_all(repository.join(".git")).unwrap();
        let file = base.join("settings/settings.json");
        let projects = Projects::load(file.clone());
        let added = projects.add(&repository).await.unwrap();
        assert_eq!(added.name, "acme");
        assert_eq!(projects.add(&repository.join("../acme")).await.unwrap().id, added.id);
        assert_eq!(Projects::load(file.clone()).list().await, vec![added.clone()]);
        projects.remove(added.id).await.unwrap();
        assert!(Projects::load(file).list().await.is_empty());
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn a_removed_folder_is_remembered_and_added_again_is_the_same_project() {
        let base = folder("removed");
        for name in ["acme", "beta"] {
            std::fs::create_dir_all(base.join(name).join(".git")).unwrap();
        }
        let file = base.join("settings.json");
        let projects = Projects::load(file.clone());
        let acme = projects.add(&base.join("acme")).await.unwrap();
        let beta = projects.add(&base.join("beta")).await.unwrap();
        // Until something is removed the file has no new section: an older build reads it as before.
        let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert!(saved.get("removed").is_none());
        projects.remove(acme.id).await.unwrap();
        projects.remove(Uuid::new_v4()).await.unwrap();

        // After a restart too, and without a second record of it.
        let again = Projects::load(file.clone());
        assert_eq!((again.list().await, again.removed()), (vec![beta.clone()], vec![acme.clone()]));
        assert_eq!(again.add(&base.join("acme")).await.unwrap(), acme);
        assert_eq!(again.add(&base.join("acme")).await.unwrap(), acme);
        assert_eq!((again.list().await, again.removed()), (vec![beta, acme.clone()], vec![]));

        // None is forgotten to make room (its data would be nobody's), and a damaged section remembers nothing.
        for at in 0..120 {
            let path = base.join(format!("more-{at}"));
            std::fs::create_dir_all(path.join(".git")).unwrap();
            let more = again.add(&path).await.unwrap().id;
            again.remove(more).await.unwrap();
        }
        assert_eq!(again.removed().len(), 120);
        assert_eq!(Projects::load(file.clone()).removed(), again.removed());
        let mut damaged: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        damaged["removed"] = serde_json::json!("many");
        std::fs::write(&file, serde_json::to_vec(&damaged).unwrap()).unwrap();
        let loaded = Projects::load(file);
        assert_eq!((loaded.list().await.len(), loaded.removed()), (2, vec![]));
        let _ = std::fs::remove_dir_all(base);
    }

    /// Every setting a project can have and everything it can be allowed, all set for `id`.
    fn set_everything(projects: &Projects, id: Uuid) {
        projects.approve_file(id, &"a".repeat(64)).unwrap();
        projects.approve_runs(id, &"b".repeat(64)).unwrap();
        projects.set_shares_dependencies(id, false).unwrap();
        projects.set_lane_folders(id, vec!["web".into()]).unwrap();
        projects.set_github_started(id, Some("ada/acme")).unwrap();
        projects.remember(Remembered::LocalBypass { project: id }).unwrap();
        projects
            .set_override(&OverrideTarget::Project(id), Some(Override::BypassPermissions))
            .unwrap();
    }

    fn has_settings(projects: &Projects, id: Uuid) -> bool {
        !projects.shares_dependencies(id)
            && projects.lane_folders(id) == ["web"]
            && projects.github_started(id).as_deref() == Some("ada/acme")
            && projects.run_without_asking().projects.get(&id) == Some(&Override::BypassPermissions)
    }

    fn allowed(projects: &Projects, id: Uuid) -> [bool; 3] {
        let bypass = Remembered::LocalBypass { project: id };
        [
            projects.approved_file(id).is_some(),
            projects.approved_runs(id).is_some(),
            projects.remembers(bypass),
        ]
    }

    #[tokio::test]
    async fn a_removed_project_has_its_settings_again_after_a_restart_and_asks_again_before_it_runs_anything() {
        let (base, file, projects, [app, website, _]) = three_projects("kept").await;
        set_everything(&projects, app);
        let groups = projects.create_group("Vixentio", &[app, website]).unwrap();
        projects.remove(app).await.unwrap();

        let loaded = Projects::load(file.clone());
        assert!(loaded.registered(app).is_none());
        assert_eq!(allowed(&loaded, app), [false; 3]);
        assert!(!loaded.runs_without_asking(app, "claudeCode"));
        assert_eq!(loaded.set_lane_folders(app, vec![]).unwrap_err().reason, "projectMissing");
        assert_eq!(loaded.groups()[0].projects, vec![website], "it isn't shown in its group");

        assert_eq!(loaded.add(&base.join("app")).await.unwrap().id, app);
        assert!(has_settings(&loaded, app));
        assert_eq!(loaded.groups(), groups, "its place in the group too");
        assert!(has_settings(&Projects::load(file), app));
        assert_eq!(allowed(&loaded, app), [false; 3], "Never ask is still its mode, and asks once more");
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn erasing_forgets_every_setting_of_that_project_alone_listed_or_removed() {
        let (base, file, projects, [app, website, tools]) = three_projects("erased").await;
        for id in [app, website, tools] {
            set_everything(&projects, id);
        }
        projects.create_group("Vixentio", &[app, website]).unwrap();
        projects.create_group("Tools", &[tools]).unwrap();
        let before = everything(&base.join("app"));
        projects.remove(app).await.unwrap();
        projects.erase(app).unwrap();
        projects.erase(tools).unwrap();
        projects.erase(Uuid::new_v4()).unwrap();

        assert_eq!(everything(&base.join("app")), before, "its folder is as it was");
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(!text.contains(&app.to_string()) && !text.contains(&tools.to_string()), "{text}");
        let loaded = Projects::load(file);
        assert_eq!(
            (loaded.list().await.len(), loaded.removed().len(), loaded.groups().len()),
            (1, 0, 1)
        );
        assert!(has_settings(&loaded, website) && allowed(&loaded, website) == [true; 3]);
        let new = loaded.add(&base.join("app")).await.unwrap().id;
        assert!(new != app && loaded.approved_file(new).is_none(), "added again it's a new project");
        let _ = std::fs::remove_dir_all(base);
    }

    /// Every file and folder under `root`, with what's in it and when it was written.
    fn everything(root: &Path) -> Vec<(PathBuf, Option<Vec<u8>>, std::time::SystemTime)> {
        let mut found = Vec::new();
        let mut left = vec![root.to_path_buf()];
        while let Some(path) = left.pop() {
            let about = std::fs::symlink_metadata(&path).unwrap();
            let words = about.is_file().then(|| std::fs::read(&path).unwrap());
            if about.is_dir() {
                left.extend(std::fs::read_dir(&path).unwrap().map(|entry| entry.unwrap().path()));
            }
            found.push((path, words, about.modified().unwrap()));
        }
        found.sort();
        found
    }

    #[tokio::test]
    async fn removing_a_project_leaves_its_folder_its_files_and_its_git_state_as_they_were() {
        let base = folder("untouched");
        let repository = base.join("shop");
        make_scratch(&repository).await.unwrap();
        // Work of the person's own: a changed file, a new one, and one that's staged.
        std::fs::write(repository.join("README.md"), "mine\n").unwrap();
        std::fs::write(repository.join("notes.txt"), "not added\n").unwrap();
        std::fs::write(repository.join("staged.txt"), "added\n").unwrap();
        let git = |args: &'static [&'static str]| crate::base_diff::run(crate::base_diff::git(&repository), args, 4096);
        git(&["add", "staged.txt"]).await.unwrap();
        let status = &["status", "--porcelain=v2", "--branch"];
        let before = git(status).await.unwrap();
        assert!(!before.is_empty());
        let files = everything(&repository);

        let projects = Projects::load(base.join("settings/settings.json"));
        let id = projects.add(&repository).await.unwrap().id;
        projects.remove(id).await.unwrap();
        assert_eq!(everything(&repository), files);
        assert_eq!(projects.add(&repository).await.unwrap().id, id);
        assert_eq!(everything(&repository), files);
        assert_eq!(git(status).await.unwrap(), before);
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn only_the_latest_approved_digest_survives_reload_and_removal_revokes_it() {
        let base = folder("trust");
        std::fs::create_dir_all(base.join(".git")).unwrap();
        let file = base.join("settings.json");
        let projects = Projects::load(file.clone());
        let id = projects.add(&base).await.unwrap().id;
        let other = Uuid::new_v4();
        let digest = "a".repeat(64);
        assert!(projects.approve_file(id, "invalid").is_err());
        assert!(projects.approve_file(other, &digest).is_err());
        assert_eq!(projects.approved_file(id), None);
        projects.approve_file(id, &digest).unwrap();
        assert_eq!(projects.approved_file(other), None);
        assert_eq!(Projects::load(file.clone()).approved_file(id), Some(digest));
        let changed = "b".repeat(64);
        projects.approve_file(id, &changed).unwrap();
        assert_eq!(Projects::load(file.clone()).approved_file(id), Some(changed));
        projects.remove(id).await.unwrap();
        assert_eq!(Projects::load(file).approved_file(id), None);
        assert!(projects.approve_file(id, &"a".repeat(64)).is_err());
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn run_actions_trust_dependency_sharing_and_archive_days_survive_reload_and_removal_revokes_the_trust() {
        let base = folder("workspaces");
        std::fs::create_dir_all(base.join(".git")).unwrap();
        let file = base.join("settings.json");
        let projects = Projects::load(file.clone());
        let id = projects.add(&base).await.unwrap().id;
        // Defaults: nothing trusted, sharing on, a week, no archive on merge; and none of it written.
        assert_eq!(projects.approved_runs(id), None);
        assert!(projects.shares_dependencies(id));
        assert_eq!(projects.workspaces(), WorkspaceSettings::default());
        let written = std::fs::read_to_string(&file).unwrap();
        assert!(!written.contains("\"runs_trust\"") && !written.contains("\"dependencies_off\"") && !written.contains("\"workspaces\""));
        assert!(projects.approve_runs(id, "short").is_err());
        assert!(projects.approve_runs(Uuid::new_v4(), &"a".repeat(64)).is_err());
        projects.approve_runs(id, &"a".repeat(64)).unwrap();
        projects.set_shares_dependencies(id, false).unwrap();
        assert!(projects
            .set_workspaces(WorkspaceSettings {
                archive_days: 0,
                archive_on_merge: true
            })
            .is_err());
        assert!(projects
            .set_workspaces(WorkspaceSettings {
                archive_days: 91,
                archive_on_merge: true
            })
            .is_err());
        projects
            .set_workspaces(WorkspaceSettings {
                archive_days: 30,
                archive_on_merge: true,
            })
            .unwrap();
        let again = Projects::load(file.clone());
        assert_eq!(again.approved_runs(id), Some("a".repeat(64)));
        assert!(!again.shares_dependencies(id));
        assert_eq!(again.dependencies_off(), vec![id]);
        assert_eq!(
            again.workspaces(),
            WorkspaceSettings {
                archive_days: 30,
                archive_on_merge: true
            }
        );
        // A damaged section reads as the defaults; the projects survive.
        let text = std::fs::read_to_string(&file)
            .unwrap()
            .replace("\"archiveDays\": 30", "\"archiveDays\": \"many\"");
        assert!(text.contains("\"many\""));
        std::fs::write(&file, text).unwrap();
        let damaged = Projects::load(file.clone());
        assert_eq!(damaged.workspaces(), WorkspaceSettings::default());
        assert_eq!(damaged.list().await.len(), 1);
        projects.remove(id).await.unwrap();
        let removed = Projects::load(file);
        assert_eq!(removed.approved_runs(id), None);
        assert!(!removed.shares_dependencies(id), "a setting stays");
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn remembered_confirmations_survive_reload_stay_apart_and_go_with_their_project() {
        let base = folder("confirmed");
        std::fs::create_dir_all(base.join("acme/.git")).unwrap();
        let file = base.join("settings.json");
        let projects = Projects::load(file.clone());
        let acme = projects.add(&base.join("acme")).await.unwrap().id;
        let (ada, jun, team, other_team) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let accept = |account, team| Remembered::Team {
            account,
            team,
            grant: TeamGrant::AcceptWithoutAsking,
        };
        projects.remember(Remembered::Hosting { account: ada }).unwrap();
        projects.remember(accept(ada, team)).unwrap();
        projects.remember(Remembered::LocalBypass { project: acme }).unwrap();
        assert!(projects.remember(Remembered::LocalBypass { project: Uuid::new_v4() }).is_err());
        let loaded = Projects::load(file.clone());
        assert!(loaded.remembers(Remembered::Hosting { account: ada }));
        assert!(
            !loaded.remembers(Remembered::Hosting { account: jun }),
            "another account inherits nothing"
        );
        assert!(loaded.remembers(accept(ada, team)));
        assert!(!loaded.remembers(accept(ada, other_team)), "another team inherits nothing");
        assert!(!loaded.remembers(accept(jun, team)));
        assert!(!loaded.remembers(Remembered::Team {
            account: ada,
            team,
            grant: TeamGrant::HostedBypass
        }));
        assert!(loaded.remembers(Remembered::LocalBypass { project: acme }));
        projects.remove(acme).await.unwrap();
        assert!(!Projects::load(file).remembers(Remembered::LocalBypass { project: acme }));
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn an_older_settings_file_loads_unchanged_and_a_damaged_section_remembers_nothing() {
        let base = folder("older");
        std::fs::create_dir_all(base.join("acme/.git")).unwrap();
        let file = base.join("settings.json");
        let projects = Projects::load(file.clone());
        projects.add(&base.join("acme")).await.unwrap();
        // Without any remembered confirmation the file has no new section: an older build reads it as before.
        let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert!(saved.get("confirmed").is_none());
        let account = Uuid::new_v4();
        let mut damaged = saved.clone();
        damaged["confirmed"] = serde_json::json!({ "accounts": { account.to_string(): { "hosting": "yes" } } });
        std::fs::write(&file, serde_json::to_vec(&damaged).unwrap()).unwrap();
        let loaded = Projects::load(file.clone());
        assert_eq!(loaded.list().await.len(), 1, "the projects survive");
        assert!(!loaded.remembers(Remembered::Hosting { account }));
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn run_without_asking_is_off_by_default_and_survives_reload() {
        let base = folder("unasked");
        std::fs::create_dir_all(base.join("acme/.git")).unwrap();
        std::fs::create_dir_all(base.join("other/.git")).unwrap();
        let file = base.join("settings.json");
        let projects = Projects::load(file.clone());
        let acme = projects.add(&base.join("acme")).await.unwrap().id;
        let other = projects.add(&base.join("other")).await.unwrap().id;
        assert_eq!(projects.run_without_asking(), RunWithoutAsking::default());
        assert!(!projects.runs_without_asking(acme, "claudeCode"), "off by default");
        // Off, the file has no new section: an older build reads it as before.
        let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert!(saved.get("run_without_asking").is_none());

        projects.set_run_without_asking(true).unwrap();
        assert!(projects.runs_without_asking(acme, "claudeCode"));
        assert!(projects.runs_without_asking(acme, "codex"));
        assert!(
            !projects.runs_without_asking(Uuid::new_v4(), "claudeCode"),
            "only projects in Vix Code"
        );
        projects
            .set_override(&OverrideTarget::Project(acme), Some(Override::AlwaysAsk))
            .unwrap();
        projects
            .set_override(&OverrideTarget::Agent("codex".into()), Some(Override::Auto))
            .unwrap();
        assert!(!projects.runs_without_asking(acme, "claudeCode"), "a project's own setting wins");
        assert!(!projects.runs_without_asking(other, "codex"), "an agent's own setting wins");
        assert!(projects.runs_without_asking(other, "claudeCode"));
        // Unknown targets and malformed agent ids are refused; following again always works.
        assert!(projects
            .set_override(&OverrideTarget::Project(Uuid::new_v4()), Some(Override::Auto))
            .is_err());
        assert!(projects
            .set_override(&OverrideTarget::Agent("not an id".into()), Some(Override::Auto))
            .is_err());
        projects.set_override(&OverrideTarget::Agent("gemini".into()), None).unwrap();

        let loaded = Projects::load(file.clone());
        assert!(loaded.run_without_asking().on);
        assert_eq!(loaded.run_without_asking().projects.get(&acme), Some(&Override::AlwaysAsk));
        assert_eq!(loaded.run_without_asking().agents.get("codex"), Some(&Override::Auto));
        projects.remove(acme).await.unwrap();
        projects.set_override(&OverrideTarget::Agent("codex".into()), None).unwrap();
        projects.set_run_without_asking(false).unwrap();
        assert!(!Projects::load(file.clone()).runs_without_asking(other, "claudeCode"));

        // A damaged section is off, and the projects survive.
        let mut damaged: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        for section in [
            serde_json::json!({ "on": "yes" }),
            serde_json::json!({ "on": true, "agents": { "rm -rf": "auto" } }),
            serde_json::json!({ "on": true, "projects": { other.to_string(): "bypassPermissions" } }),
        ] {
            damaged["run_without_asking"] = section;
            std::fs::write(&file, serde_json::to_vec(&damaged).unwrap()).unwrap();
            let loaded = Projects::load(file.clone());
            assert_eq!(loaded.list().await.len(), 1);
            assert!(!loaded.runs_without_asking(other, "claudeCode"));
        }
        let _ = std::fs::remove_dir_all(base);
    }

    fn group(name: &str, projects: &[Uuid]) -> ProjectGroup {
        ProjectGroup {
            id: Uuid::new_v4(),
            name: name.into(),
            projects: projects.to_vec(),
        }
    }

    /// Three registered folders in a fresh settings file: the base folder (removed afterwards) and their ids.
    async fn three_projects(label: &str) -> (PathBuf, PathBuf, Projects, [Uuid; 3]) {
        let base = folder(label);
        for name in ["app", "website", "tools"] {
            std::fs::create_dir_all(base.join(name).join(".git")).unwrap();
        }
        let file = base.join("settings.json");
        let projects = Projects::load(file.clone());
        let app = projects.add(&base.join("app")).await.unwrap().id;
        let website = projects.add(&base.join("website")).await.unwrap().id;
        let tools = projects.add(&base.join("tools")).await.unwrap().id;
        (base, file, projects, [app, website, tools])
    }

    #[tokio::test]
    async fn a_group_holds_projects_survives_reload_and_moving_a_project_takes_it_from_its_old_group() {
        let (base, file, projects, [app, website, tools]) = three_projects("groups").await;
        assert!(projects.groups().is_empty(), "no groups until the person makes one");
        // No groups, no new section: an older build reads the file as before.
        let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert!(saved.get("project_groups").is_none());

        let groups = projects.create_group("  Vixentio ", &[app, website, app]).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].name, "Vixentio", "the name is trimmed");
        assert_eq!(groups[0].projects, vec![app, website], "each project once, in the order given");
        let vixentio = groups[0].id;
        assert_eq!(Projects::load(file.clone()).groups(), groups, "kept across launches");

        // A project joins another group by leaving its first; the group it left keeps the rest.
        let groups = projects.create_group("Tools", &[tools, website]).unwrap();
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].projects, vec![app]);
        let tools_group = groups[1].id;
        assert_eq!(groups[1].projects, vec![tools, website]);

        // Moving into a group puts it last there; moving to no group takes it out.
        let groups = projects.move_to_group(tools, Some(vixentio)).unwrap();
        assert_eq!(groups[0].projects, vec![app, tools]);
        assert_eq!(groups[1].projects, vec![website]);
        let groups = projects.move_to_group(app, None).unwrap();
        assert_eq!(groups[0].projects, vec![tools]);
        // Moving into the group it is already in changes nothing.
        assert_eq!(projects.move_to_group(tools, Some(vixentio)).unwrap(), groups);

        // A group whose last project leaves disappears.
        let groups = projects.move_to_group(website, Some(vixentio)).unwrap();
        assert_eq!(groups.len(), 1, "Tools had only website");
        assert!(groups.iter().all(|g| g.id != tools_group));
        assert_eq!(Projects::load(file.clone()).groups(), groups);
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn renaming_and_ungrouping_change_only_the_grouping_and_never_remove_a_folder() {
        let (base, file, projects, [app, website, _]) = three_projects("ungroup").await;
        let id = projects.create_group("Vixentio", &[app, website]).unwrap()[0].id;
        let groups = projects.rename_group(id, "Vixentio apps").unwrap();
        assert_eq!(groups[0].name, "Vixentio apps");
        assert_eq!(groups[0].id, id, "renaming keeps the group's id, so its fold and place stay");
        assert!(projects.ungroup(id).unwrap().is_empty());
        assert_eq!(projects.list().await.len(), 3, "ungrouping removes no project");
        assert!(base.join("app/.git").is_dir() && base.join("website/.git").is_dir());
        let loaded = Projects::load(file);
        assert!(loaded.groups().is_empty());
        assert_eq!(loaded.list().await.len(), 3);
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn a_removed_project_isnt_shown_in_its_group_nor_a_group_of_nothing_else() {
        let (base, file, projects, [app, website, tools]) = three_projects("remove").await;
        projects.create_group("Vixentio", &[app, website]).unwrap();
        projects.create_group("Tools", &[tools]).unwrap();
        projects.remove(website).await.unwrap();
        let groups = Projects::load(file.clone()).groups();
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].projects, vec![app]);
        projects.remove(tools).await.unwrap();
        let groups = Projects::load(file).groups();
        assert_eq!(groups.len(), 1, "Tools held only the removed folder");
        assert_eq!(groups[0].name, "Vixentio");
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn bad_names_unknown_projects_and_missing_groups_are_refused_and_change_nothing() {
        let (base, file, projects, [app, website, _]) = three_projects("refused").await;
        let id = projects.create_group("Vixentio", &[app]).unwrap()[0].id;
        for name in ["", "   ", "Tab\tin it", "Line\nbreak", &"x".repeat(MAX_GROUP_NAME + 1)] {
            assert_eq!(
                projects.create_group(name, &[website]).unwrap_err().reason,
                "invalidInput",
                "{name:?}"
            );
            assert_eq!(projects.rename_group(id, name).unwrap_err().reason, "invalidInput", "{name:?}");
        }
        assert!(
            projects.create_group(&"é".repeat(MAX_GROUP_NAME), &[website]).is_ok(),
            "the limit counts characters"
        );
        projects.move_to_group(website, None).unwrap();
        let before = std::fs::read(&file).unwrap();
        assert_eq!(projects.create_group("Empty", &[]).unwrap_err().reason, "invalidInput");
        assert_eq!(
            projects.create_group("Stranger", &[Uuid::new_v4()]).unwrap_err().reason,
            "projectMissing"
        );
        assert_eq!(
            projects.move_to_group(Uuid::new_v4(), Some(id)).unwrap_err().reason,
            "projectMissing"
        );
        assert_eq!(
            projects.move_to_group(app, Some(Uuid::new_v4())).unwrap_err().reason,
            "groupMissing"
        );
        assert_eq!(projects.rename_group(Uuid::new_v4(), "Other").unwrap_err().reason, "groupMissing");
        assert_eq!(projects.ungroup(Uuid::new_v4()).unwrap_err().reason, "groupMissing");
        assert_eq!(std::fs::read(&file).unwrap(), before, "a refusal writes nothing");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn tidying_keeps_only_known_projects_once_drops_empty_or_badly_named_groups_and_caps_their_number() {
        let projects: Vec<Project> = (0..4)
            .map(|n| Project {
                id: Uuid::new_v4(),
                name: format!("p{n}"),
                root: PathBuf::from(format!("/p{n}")),
            })
            .collect();
        let [a, b, c, d] = [projects[0].id, projects[1].id, projects[2].id, projects[3].id];
        let first = group("First", &[a, Uuid::new_v4(), b, a]);
        let mut repeated = group("Repeated id", &[d]);
        repeated.id = first.id;
        let groups = vec![
            first.clone(),
            group("Second", &[b, c]),
            group("Only strangers", &[Uuid::new_v4()]),
            group("   ", &[d]),
            repeated,
            group(" Padded ", &[d]),
        ];
        let tidy = tidy_groups(groups, projects.iter());
        assert_eq!(tidy.len(), 3);
        assert_eq!(tidy[0].projects, vec![a, b], "unknown and repeated projects go");
        assert_eq!(tidy[1].projects, vec![c], "b stays in the group it was in first");
        assert_eq!(tidy[2].name, "Padded");
        assert_eq!(tidy[2].projects, vec![d]);

        let many: Vec<_> = (0..MAX_GROUPS + 5)
            .map(|n| group(&format!("g{n}"), &[projects[n % 4].id]))
            .collect();
        assert!(tidy_groups(many, projects.iter()).len() <= MAX_GROUPS);
    }

    #[tokio::test]
    async fn an_older_file_and_a_damaged_groups_section_load_with_the_projects_intact() {
        let (base, file, projects, [app, website, tools]) = three_projects("damaged").await;
        let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let good = serde_json::json!({ "id": Uuid::new_v4(), "name": "Vixentio", "projects": [app, website] });
        for (section, kept) in [
            (serde_json::json!("not a list"), 0),
            (serde_json::json!({ "id": "x" }), 0),
            (
                serde_json::json!([{ "id": "not a uuid", "name": "Bad", "projects": [tools] }, good.clone()]),
                1,
            ),
            (serde_json::json!([{ "name": "No id", "projects": [tools] }, good.clone(), 7]), 1),
            (
                serde_json::json!([good.clone(), { "id": Uuid::new_v4(), "name": "Tools", "projects": [tools] }]),
                2,
            ),
        ] {
            let mut damaged = saved.clone();
            damaged["project_groups"] = section.clone();
            std::fs::write(&file, serde_json::to_vec(&damaged).unwrap()).unwrap();
            let loaded = Projects::load(file.clone());
            assert_eq!(loaded.list().await.len(), 3, "the projects survive {section}");
            assert_eq!(loaded.groups().len(), kept, "{section}");
        }
        drop(projects);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn plain_folders_linked_worktrees_and_missing_folders_are_refused() {
        let plain = folder("plain");
        assert_eq!(validate_folder(&plain).unwrap_err().reason, "notARepository");
        let linked = folder("linked");
        std::fs::write(linked.join(".git"), "gitdir: /elsewhere/.git/worktrees/linked\n").unwrap();
        assert_eq!(validate_folder(&linked).unwrap_err().reason, "linkedWorktree");
        assert_eq!(validate_folder(Path::new("/nonexistent/vix")).unwrap_err().reason, "folderMissing");
        let _ = std::fs::remove_dir_all(plain);
        let _ = std::fs::remove_dir_all(linked);
    }

    /// The engine takes a root like `C:\Users\…`; std's canonical `\\?\C:\…` would be refused as not absolute.
    #[cfg(windows)]
    #[test]
    fn windows_roots_are_ordinary_drive_paths() {
        let repository = folder("drive");
        std::fs::create_dir_all(repository.join(".git")).unwrap();
        let root = validate_folder(&repository).unwrap();
        let text = root.to_str().unwrap();
        assert!(!text.starts_with(r"\\?\"), "{text}");
        assert_eq!(text.as_bytes()[1], b':');
        let _ = std::fs::remove_dir_all(repository);
    }

    #[tokio::test]
    async fn the_scratch_folder_is_a_repository_with_one_commit_made_once() {
        let home = folder("scratch");
        let folder = home.join("Scratch");
        make_scratch(&folder).await.unwrap();
        let head = || std::fs::read_to_string(folder.join(".git/refs/heads/main")).unwrap();
        let first = head();
        assert_eq!(first.trim().len(), 40);
        // Again: the same commit, and what's there isn't written over.
        std::fs::write(folder.join("README.md"), "mine").unwrap();
        make_scratch(&folder).await.unwrap();
        assert_eq!(head(), first);
        assert_eq!(std::fs::read_to_string(folder.join("README.md")).unwrap(), "mine");
        // An ordinary project from here on, the same one each time.
        let projects = Projects::load(home.join("settings.json"));
        let added = projects.add(&folder).await.unwrap();
        assert_eq!(added.name, "Scratch");
        assert_eq!(projects.add(&folder).await.unwrap(), added);
        let _ = std::fs::remove_dir_all(home);
        assert_eq!(projects.list().await.len(), 1);
    }
}
