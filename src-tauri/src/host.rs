//! Host settings share a single atomic writer with the project registry. The engine never chooses a folder.
mod platform;
mod repo;

use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::ser::SerializeStruct;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::Account;
use crate::config::Backend;
use crate::failure::Failure;
use crate::features::{self, Availability, Feature, Features};
use crate::projects::{Project, Projects};
use crate::rpc::{Connection, NotificationSink};

const MAX_TEAMS: usize = 50;
const MAX_PROJECTS: usize = 200;
const MAX_STARTED: usize = 50;
const MAX_PERSON_NAME: usize = 200;
const MAX_REPOSITORY_HASH: usize = 128;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HostSettings {
    device: Uuid,
    #[serde(default)]
    owner: Option<Uuid>,
    is_sharing: bool,
    policies: BTreeMap<Uuid, HostPolicy>,
    started: Vec<Started>,
    #[serde(default)]
    awake_with_lid_closed: bool,
    /// Settings › Agents › Learn from finished team requests. Written only once it's off, so a file an earlier version
    /// reads stays the same until then.
    #[serde(default = "on", skip_serializing_if = "is_on")]
    memory_pass: bool,
}

fn on() -> bool {
    true
}

fn is_on(value: &bool) -> bool {
    *value
}

impl Default for HostSettings {
    fn default() -> Self {
        Self {
            device: Uuid::new_v4(),
            owner: None,
            is_sharing: false,
            policies: BTreeMap::new(),
            started: Vec::new(),
            awake_with_lid_closed: false,
            memory_pass: true,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Started {
    request: Uuid,
    task: Uuid,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PolicyPerson {
    pub(crate) id: Uuid,
    pub(crate) name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Acceptance {
    Ask,
    Editors,
    People,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Mode {
    AlwaysAsk,
    Auto,
    BypassPermissions,
}

/// Local hours as minutes after midnight (0..1439), matching `HostPolicy.Hours` in `HostPolicy.swift`.
/// An end before the start runs past midnight.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Hours {
    pub(crate) start: u16,
    pub(crate) end: u16,
}

/// Exact wire match for `HostPolicy` in `Packages/VixentioCollaboration/.../HostPolicy.swift`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct HostPolicy {
    pub(crate) acceptance: Acceptance,
    pub(crate) people: Vec<PolicyPerson>,
    pub(crate) modes: BTreeSet<Mode>,
    pub(crate) agent_limit: Option<u16>,
    pub(crate) hours: Option<Hours>,
    /// The agent teammates' requests run with here, and its model (none: the agent's own); none: Claude Code.
    pub(crate) agent: Option<String>,
    pub(crate) model: Option<String>,
}

/// The agents the server lets a team's request run with.
const HOSTED_AGENTS: [&str; 3] = ["claudeCode", "codex", "gemini"];
const MAX_MODEL: usize = 200;

fn deserialize_present_option<'de, D>(deserializer: D) -> Result<Option<Option<u16>>, D::Error>
where
    D: Deserializer<'de>,
{
    Option::<u16>::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WireHostPolicy {
    acceptance: Acceptance,
    #[serde(default)]
    people: Vec<PolicyPerson>,
    modes: BTreeSet<Mode>,
    #[serde(default, deserialize_with = "deserialize_present_option")]
    agent_limit: Option<Option<u16>>,
    #[serde(default)]
    max_agents: Option<u16>,
    #[serde(default)]
    hours: Option<Hours>,
    #[serde(default)]
    agent: Option<String>,
    #[serde(default)]
    model: Option<String>,
}

impl<'de> Deserialize<'de> for HostPolicy {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let wire = WireHostPolicy::deserialize(deserializer)?;
        let agent_limit = match wire.agent_limit {
            Some(limit) => limit,
            None => wire.max_agents.filter(|&n| n != 2),
        };
        Ok(Self {
            acceptance: wire.acceptance,
            people: wire.people,
            modes: wire.modes,
            agent_limit,
            hours: wire.hours,
            agent: wire.agent,
            model: wire.model.filter(|model| !model.is_empty()),
        })
    }
}

impl Serialize for HostPolicy {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let len = 5 + [self.hours.is_some(), self.agent.is_some(), self.model.is_some()]
            .into_iter()
            .filter(|set| *set)
            .count();
        let mut s = serializer.serialize_struct("HostPolicy", len)?;
        s.serialize_field("acceptance", &self.acceptance)?;
        s.serialize_field("people", &self.people)?;
        s.serialize_field("agentLimit", &self.agent_limit)?;
        s.serialize_field("maxAgents", &self.agent_limit.map_or(8, |n| n.min(8)))?;
        s.serialize_field("modes", &self.modes)?;
        if let Some(hours) = &self.hours {
            s.serialize_field("hours", hours)?;
        }
        if let Some(agent) = &self.agent {
            s.serialize_field("agent", agent)?;
        }
        if let Some(model) = &self.model {
            s.serialize_field("model", model)?;
        }
        s.end()
    }
}

impl HostPolicy {
    fn validate(&mut self) -> Result<(), Failure> {
        if self.people.len() > 1000 {
            return Err(Failure::invalid("Invalid hosting policy."));
        }
        let mut seen = BTreeSet::new();
        let mut clean_people = Vec::with_capacity(self.people.len());
        for person in &self.people {
            let name = person.name.trim();
            if person.id.is_nil() || name.chars().count() > MAX_PERSON_NAME || name.chars().any(char::is_control) {
                return Err(Failure::invalid("Invalid hosting policy."));
            }
            if seen.insert(person.id) {
                clean_people.push(PolicyPerson {
                    id: person.id,
                    name: name.to_string(),
                });
            }
        }
        self.people = clean_people;
        if self.agent_limit.is_some_and(|n| !(1..=1000).contains(&n))
            || self
                .hours
                .as_ref()
                .is_some_and(|h| h.start >= 1440 || h.end >= 1440 || h.start == h.end)
            || self.agent.as_deref().is_some_and(|agent| !HOSTED_AGENTS.contains(&agent))
            || self
                .model
                .as_deref()
                .is_some_and(|model| self.agent.is_none() || model.chars().count() > MAX_MODEL || model.chars().any(char::is_control))
        {
            return Err(Failure::invalid("Invalid hosting policy."));
        }
        Ok(())
    }
}

/// A hosting policy from the webview, checked.
pub(crate) fn parse_policy(policy: Value) -> Result<HostPolicy, Failure> {
    let mut policy: HostPolicy = serde_json::from_value(policy).map_err(|_| Failure::invalid("Invalid hosting policy."))?;
    policy.validate()?;
    Ok(policy)
}

impl HostSettings {
    /// Settings › Hosting › Keep awake with the lid closed (power.rs). Off by default.
    pub(crate) fn awake_with_lid_closed(&self) -> bool {
        self.awake_with_lid_closed
    }

    pub(crate) fn set_awake_with_lid_closed(&mut self, on: bool) {
        self.awake_with_lid_closed = on;
    }

    /// This install's device id, the one hosted runs and a person's own team threads report.
    pub(crate) fn device(&self) -> Uuid {
        self.device
    }

    pub(crate) fn validate(&mut self) -> Result<(), Failure> {
        if self.device.is_nil() || self.owner.is_some_and(|id| id.is_nil()) || self.policies.len() > MAX_PROJECTS {
            return Err(Failure::invalid("Invalid hosting settings."));
        }
        for (target, policy) in &mut self.policies {
            if target.is_nil() {
                return Err(Failure::invalid("Invalid hosting policy."));
            }
            policy.validate()?;
        }
        // Most recent mapping wins, even if an engine replays a completed start.
        let mut requests = BTreeSet::new();
        self.started.reverse();
        self.started.retain(|s| requests.len() < MAX_STARTED && requests.insert(s.request));
        self.started.reverse();
        if self.started.iter().any(|s| s.request.is_nil() || s.task.is_nil()) {
            return Err(Failure::invalid("Invalid hosted task."));
        }
        Ok(())
    }

    fn select_owner(&mut self, user: Uuid) {
        if self.owner != Some(user) {
            self.owner = Some(user);
            self.policies.clear();
            self.started.clear();
            self.is_sharing = false;
        }
    }
}

/// A registered folder's repository fingerprint, as the team links compare it (`TeamRepositoryKey`'s SHA-256).
pub fn local_repository_hash(root: &std::path::Path) -> Option<String> {
    repo::repository_hash(root)
}

/// A registered folder's repository as `github.com/acme/web`.
pub(crate) fn local_repository(root: &std::path::Path) -> Option<String> {
    repo::normalize_repository_key(&repo::origin_url(root)?)
}

/// The fingerprint of a repository's address.
pub(crate) fn repository_fingerprint(address: &str) -> Option<String> {
    Some(repo::sha256_hex(repo::normalize_repository_key(address)?.as_bytes()))
}

/// One linked team project from `sharing` `teamProjects`, carrying the team's repository fingerprint.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TeamProjectLink {
    pub share: Uuid,
    pub project: Uuid,
    pub name: String,
    pub repository_hash: String,
    pub role: String,
}

/// Parses `sharing` `teamProjects` (`{ "projects": [{ share, project, name, repository, role, ... }] }`).
pub fn parse_team_projects(answer: &Value) -> Vec<TeamProjectLink> {
    let Some(items) = answer.get("projects").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut links = Vec::new();
    for item in items.iter().take(500) {
        let Some(share) = item.get("share").and_then(Value::as_str).and_then(|s| Uuid::parse_str(s).ok()) else {
            continue;
        };
        let Some(project) = item.get("project").and_then(Value::as_str).and_then(|s| Uuid::parse_str(s).ok()) else {
            continue;
        };
        let Some(name) = item.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Some(role) = item.get("role").and_then(Value::as_str) else {
            continue;
        };
        let Some(hash) = item
            .get("repository")
            .or_else(|| item.get("repositoryHash"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= MAX_REPOSITORY_HASH && s.bytes().all(|b| b.is_ascii() && !b.is_ascii_whitespace()))
        else {
            continue;
        };
        if share.is_nil() || project.is_nil() {
            continue;
        }
        links.push(TeamProjectLink {
            share,
            project,
            name: name.chars().take(200).collect(),
            repository_hash: hash.to_ascii_lowercase(),
            role: role.to_string(),
        });
    }
    links
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct HostPlace {
    share: Uuid,
    projects: Vec<HostPlaceProject>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct HostPlaceProject {
    id: Uuid,
    root: String,
    repository_hash: String,
    name: String,
}

/// Matches registered local project folders against team project records by repository hash (`TeamRepositoryKey` SHA-256),
/// grouping by team share in the exact `HostConfigureParams.Place` shape expected by `HostWire.swift`.
fn build_places(local: &[Project], links: &[TeamProjectLink]) -> Vec<HostPlace> {
    let mut local_by_hash: BTreeMap<String, &Project> = BTreeMap::new();
    for project in local {
        if let Some(hash) = repo::repository_hash(&project.root) {
            local_by_hash.entry(hash).or_insert(project);
        }
    }
    let mut by_share: BTreeMap<Uuid, Vec<HostPlaceProject>> = BTreeMap::new();
    let mut total_projects = 0usize;
    for link in links {
        if !matches!(link.role.as_str(), "owner" | "editor") {
            continue;
        }
        let Some(folder) = local_by_hash.get(&link.repository_hash) else {
            continue;
        };
        let Some(root) = folder.root.to_str() else {
            continue;
        };
        let is_new_share = !by_share.contains_key(&link.share);
        if is_new_share && by_share.len() >= MAX_TEAMS {
            continue;
        }
        if total_projects >= MAX_PROJECTS {
            break;
        }
        let entries = by_share.entry(link.share).or_default();
        if entries.iter().any(|existing| existing.id == link.project) {
            continue;
        }
        entries.push(HostPlaceProject {
            id: link.project,
            root: root.to_string(),
            repository_hash: link.repository_hash.clone(),
            name: link.name.clone(),
        });
        total_projects += 1;
    }
    by_share
        .into_iter()
        .map(|(share, projects)| HostPlace { share, projects })
        .collect()
}

/// Expands team-level policies onto each matched project in `places` so `HostPresenceLoop` finds each project's policy
/// by project UUID while keeping explicit per-project policies intact.
fn wire_policies(stored: &BTreeMap<Uuid, HostPolicy>, places: &[HostPlace]) -> BTreeMap<Uuid, HostPolicy> {
    let mut out = BTreeMap::new();
    let mut share_ids = BTreeSet::new();
    for place in places {
        share_ids.insert(place.share);
        for project in &place.projects {
            if out.len() >= MAX_PROJECTS {
                break;
            }
            if let Some(policy) = stored.get(&project.id).or_else(|| stored.get(&place.share)) {
                out.insert(project.id, policy.clone());
            }
        }
    }
    for (id, policy) in stored {
        if out.len() >= MAX_PROJECTS {
            break;
        }
        if !share_ids.contains(id) {
            out.entry(*id).or_insert_with(|| policy.clone());
        }
    }
    out
}

fn wire_started(started: &[Started]) -> BTreeMap<Uuid, Uuid> {
    started.iter().map(|s| (s.request, s.task)).collect()
}

fn host_platform() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "macOS"
    }
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        std::env::consts::OS
    }
}

fn public_origin(backend: &Backend) -> Option<String> {
    let origin = backend.url.origin().ascii_serialization();
    (origin.starts_with("https://") || origin.starts_with("http://")).then_some(origin)
}

#[cfg(any(target_os = "macos", test))]
const SLEEP_LIMIT: Duration = Duration::from_secs(3);
const RPC_LIMIT: Duration = Duration::from_secs(15);
/// The engine bounds a final message to 4,000 Unicode scalars; the renderer gets no more than that.
const FINAL_MESSAGE_LIMIT: usize = 4_000;

fn no_final_message() -> Failure {
    Failure::new("messageUnavailable", "This computer has no final message for that run.")
}

#[derive(Clone, Copy)]
pub(crate) enum ResultAction {
    Share,
    Continue,
}

fn result_failure(reason: &str) -> Failure {
    let safe = match reason {
        "noChanges"
        | "work_not_linked"
        | "review_needs_capture"
        | "review_already_bound"
        | "stale_review_version"
        | "team_role_not_allowed"
        | "pictureUploadFailed"
        | "noAcceptedGuidance"
        | "tooManyInstructions"
        | "stale_instruction"
        | "instruction_closed"
        | "run_question_closed"
        | "steer_not_allowed"
        | "continuationRefused"
        | "hostNotConfigured"
        | "reviewUnavailable"
        | "work_not_found"
        | "run_lease_lost"
        | "operation_conflict"
        | "update_required"
        | "rate_limited" => reason,
        _ => "hostResultFailed",
    };
    Failure::new(safe, "This Mac couldn’t confirm the result. Check the run before trying again.")
}

#[derive(Default)]
struct Session {
    connection: Option<Arc<Connection>>,
    move_v1: bool,
    /// The engine answers `host.finalMessage` (`hostFinalMessageV1`).
    final_message_v1: bool,
    share_review: bool,
    continue_with_guidance: bool,
    /// From the last engine's `hello` (features.rs); kept while it restarts.
    features: Option<Features>,
    user: Option<Uuid>,
    /// The engine takes `team.configure` (`teamContextV1`), hosting or not.
    team_connection: Option<Arc<Connection>>,
    /// The person signed out (or their session ended). Without it, no `user` only means it isn't known yet: the stored
    /// session is still being read, or another account is signing in.
    signed_out: bool,
    lock: Option<File>,
    takeover: bool,
    state: Value,
    stopping: bool,
    team_projects: Vec<TeamProjectLink>,
}

pub struct Host {
    projects: Arc<Projects>,
    emit: NotificationSink,
    lock_path: PathBuf,
    bridge: Box<dyn platform::Bridge>,
    recovery: Box<dyn platform::RecoveryLauncher>,
    server: Option<(reqwest::Client, Backend, Arc<Account>)>,
    // Serialize configuration changes, never sleep or the RPC reader. The engine can send
    // host.persist before it answers an in-flight configure request.
    changes: tokio::sync::Mutex<()>,
    session: Mutex<Session>,
    /// The sleep helper confirms this Mac stays awake and its lid is closed (power.rs): what the team is told.
    lid_closed_awake: std::sync::atomic::AtomicBool,
    /// This build is Windows: a missing capability is withheld there, not an older engine (features.rs).
    windows: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Persist {
    policies: Option<BTreeMap<Uuid, HostPolicy>>,
    started: Option<BTreeMap<Uuid, Uuid>>,
    is_sharing: Option<bool>,
}

fn unavailable() -> Failure {
    Failure::new("hostUnavailable", "This engine isn't available for hosting.")
}

fn signed_out() -> Failure {
    Failure::new("signedOut", "Sign in to host on this computer.")
}

fn device_is_live(item: &Value) -> bool {
    item["online"] == true
        || item["spaces"]
            .as_array()
            .is_some_and(|spaces| spaces.iter().any(|space| space["live"] == true))
}

fn another_device(answer: &Value, name: &str, device: Uuid) -> bool {
    answer["devices"].as_array().is_some_and(|devices| {
        devices.iter().any(|item| {
            let id = item.get("device").or_else(|| item.get("id")).and_then(Value::as_str);
            let label = item
                .get("computerName")
                .or_else(|| item.get("deviceName"))
                .or_else(|| item.get("name"))
                .and_then(Value::as_str);
            label == Some(name) && device_is_live(item) && id.and_then(|s| Uuid::parse_str(s).ok()).is_some_and(|id| id != device)
        })
    })
}

impl Host {
    pub fn new(
        projects: Arc<Projects>,
        emit: NotificationSink,
        lock_path: PathBuf,
        server: Option<(reqwest::Client, Backend, Arc<Account>)>,
        user: Option<Uuid>,
    ) -> Self {
        Self {
            projects,
            emit,
            lock_path,
            server,
            bridge: Box::new(platform::SystemBridge),
            recovery: Box::new(platform::SystemRecoveryLauncher),
            changes: Default::default(),
            session: Mutex::new(Session {
                user,
                ..Default::default()
            }),
            lid_closed_awake: Default::default(),
            windows: cfg!(windows),
        }
    }

    /// Debug-only helper for throwaway E2E tests so they never touch a developer's running Vixentio Bridge app.
    #[cfg(debug_assertions)]
    pub fn with_isolated_bridge(mut self) -> Self {
        struct NoBridge;
        impl platform::Bridge for NoBridge {
            fn running(&self) -> bool {
                false
            }
            fn terminate(&self) {}
        }
        self.bridge = Box::new(NoBridge);
        self
    }

    pub(crate) async fn connected(&self, connection: Arc<Connection>, hello: &Value) {
        // A drain belongs to the engine it was for: after a restart (engine.rs) hosting comes back as configured.
        {
            let mut session = self.session.lock().unwrap();
            session.stopping = false;
            session.features = Some(Features::from_hello(hello, self.windows));
        }
        let Some(caps) = hello["capabilities"].as_array() else { return };
        let _change = self.changes.lock().await;
        if caps.iter().any(|c| c == "teamContextV1") {
            self.session.lock().unwrap().team_connection = Some(connection.clone());
            let _ = self.configure_team().await;
        }
        if !caps.iter().any(|c| c == "hostV1") {
            return;
        }
        {
            let mut session = self.session.lock().unwrap();
            session.connection = Some(connection);
            session.move_v1 = caps.iter().any(|c| c == "moveV1");
            session.share_review = !self.windows && caps.iter().any(|c| c == "hostShareReviewV1");
            session.continue_with_guidance = !self.windows && caps.iter().any(|c| c == "hostContinueWithGuidanceV1");
            session.final_message_v1 = caps.iter().any(|c| c == "hostFinalMessageV1");
        }
        self.refresh(true).await;
    }

    pub(crate) fn disconnected(&self) {
        let mut session = self.session.lock().unwrap();
        session.connection = None;
        session.team_connection = None;
        session.move_v1 = false;
        session.final_message_v1 = false;
        session.share_review = false;
        session.continue_with_guidance = false;
        session.state = Value::Null;
        session.lock.take();
    }

    /// Whether the engine's last `host.state` lists a teammate's run here that hasn't ended: an automatic engine
    /// restart waits for it (health.rs).
    pub(crate) fn has_run_in_progress(&self) -> bool {
        let session = self.session.lock().unwrap();
        session.connection.is_some() && crate::health::hosted_runs(&session.state)
    }

    /// The account hosting is configured for: every engine call to the server is fenced against it.
    pub fn user(&self) -> Option<Uuid> {
        self.session.lock().unwrap().user
    }

    /// Whether this computer hosts for the account signed in now.
    pub(crate) fn is_sharing(&self) -> bool {
        let user = self.session.lock().unwrap().user;
        let settings = self.projects.host();
        user.is_some() && user == settings.owner && settings.is_sharing
    }

    /// The team's saved policy, when it's the signed-in account's. None means none is saved.
    pub(crate) fn stored_policy(&self, team: Uuid) -> Option<HostPolicy> {
        let user = self.session.lock().unwrap().user;
        let settings = self.projects.host();
        (user.is_some() && user == settings.owner)
            .then(|| settings.policies.get(&team).cloned())
            .flatten()
    }

    /// The team's title as the engine last reported it (from the server), if hosting is live.
    pub(crate) fn team_title(&self, team: Uuid) -> Option<String> {
        let session = self.session.lock().unwrap();
        session.state["teams"].as_array()?.iter().find_map(|item| {
            let id = item
                .get("share")
                .or_else(|| item.get("team"))
                .or_else(|| item.get("id"))?
                .as_str()?;
            (id.parse::<Uuid>().ok()? == team)
                .then(|| {
                    item.get("title")
                        .or_else(|| item.get("name"))
                        .or_else(|| item.get("teamTitle"))?
                        .as_str()
                        .map(str::to_string)
                })
                .flatten()
        })
    }

    /// Refuses `feature` when the engine withholds it on this platform, with the fixed sentence, before anything else is
    /// asked or tried. An older engine goes on as before (its own refusals say to update it).
    pub(crate) fn refuse_withheld(&self, feature: Feature) -> Result<(), Failure> {
        let why = self.session.lock().unwrap().features.map(|features| features.get(feature));
        match why {
            Some(why @ Availability::Platform) => Err(features::refusal(feature, why).expect("a refusal")),
            _ => Ok(()),
        }
    }

    fn connection(&self) -> Result<Arc<Connection>, Failure> {
        let session = self.session.lock().unwrap();
        if session.stopping {
            return Err(unavailable());
        }
        session.connection.clone().ok_or_else(unavailable)
    }

    pub fn state(&self) -> Value {
        let session = self.session.lock().unwrap();
        let settings = self.projects.host();
        let owned = session.user.is_some() && session.user == settings.owner;
        json!({
            "supported": session.connection.is_some(),
            "moveSupported": session.move_v1,
            "shareReviewSupported": session.share_review,
            "continueWithGuidanceSupported": session.continue_with_guidance,
            "device": settings.device,
            "isSharing": owned && settings.is_sharing,
            "awakeWithLidClosed": settings.awake_with_lid_closed,
            "policies": if owned { json!(settings.policies) } else { json!({}) },
            // Whether this engine runs memory passes at all, and whether the person lets it.
            "memoryPassSupported": session.team_connection.is_some(),
            "memoryPass": settings.memory_pass,
            "takeover": session.takeover,
            "state": session.state,
        })
    }

    // Called synchronously in wire order. Never expose host.persist or the reverse RPC to the renderer.
    pub(crate) fn notification(self: &Arc<Self>, method: String, params: Value) {
        {
            let session = self.session.lock().unwrap();
            if session.connection.is_none() || (session.stopping && method != "host.persist") {
                return;
            }
        }
        match method.as_str() {
            "host.state" if params.is_object() => {
                self.session.lock().unwrap().state = params.clone();
                (self.emit)(method, params);
            }
            "host.ask" if params.get("request").is_some() => (self.emit)(method, params),
            "host.persist" => {
                let Ok(change) = serde_json::from_value::<Persist>(params) else {
                    return;
                };
                let session = self.session.lock().unwrap();
                let Some(user) = session.user else { return };
                let before = self.projects.host();
                if before.owner.is_some_and(|owner| owner != user) {
                    return;
                }
                let result = self.projects.update_host(|h| {
                    h.select_owner(user);
                    // Merge partial updates from the engine rather than discarding unrelated entries.
                    if let Some(policies) = change.policies {
                        for (id, policy) in policies {
                            h.policies.insert(id, policy);
                        }
                    }
                    if let Some(started) = change.started {
                        for (request, task) in started {
                            if let Some(existing) = h.started.iter_mut().find(|s| s.request == request) {
                                existing.task = task;
                            } else {
                                h.started.push(Started { request, task });
                            }
                        }
                    }
                    if let Some(sharing) = change.is_sharing {
                        h.is_sharing = sharing;
                    }
                });
                drop(session);
                if let Err(error) = result {
                    self.report(error);
                } else if before.is_sharing != self.projects.host().is_sharing {
                    // A remote stop must drain the lease and release the advisory lock too.
                    let host = self.clone();
                    tokio::spawn(async move {
                        host.projects_changed().await;
                    });
                }
            }
            _ => {}
        }
    }

    fn report(&self, error: Failure) {
        (self.emit)("host.error".into(), json!({"reason":error.reason}));
    }

    async fn claim(&self, device: Uuid, name: Option<&str>) -> Result<(), Failure> {
        if self.session.lock().unwrap().lock.is_some() {
            return Ok(());
        }
        if self.bridge.running() {
            self.session.lock().unwrap().takeover = true;
            (self.emit)("host.takeover".into(), json!({}));
            return Err(Failure::new("bridgeRunning", "Vixentio Bridge is running."));
        }
        let lock = platform::acquire(&self.lock_path, device)?;
        if let (Some((http, backend, account)), Some(name)) = (&self.server, name) {
            let answer = crate::backend::call(http, backend, account, "sharing", json!({"action":"devicesList"})).await?;
            if another_device(&answer, name, device) {
                return Err(Failure::new("hostBusy", "Another device with this name is hosting."));
            }
        }
        self.session.lock().unwrap().lock = Some(lock);
        Ok(())
    }

    // Caller owns changes. Never reuse the previous person's policy or replay their requests.
    async fn configure(&self, restore: bool) -> Result<(), Failure> {
        let connection = self.connection()?;
        let user = self.session.lock().unwrap().user;
        let settings = self.projects.host();
        let owned = user.is_some() && user == settings.owner;
        let enabled = owned && settings.is_sharing;
        let local_projects = self.projects.list().await;
        let name = (enabled && self.server.is_some()).then(platform::device_name).flatten();
        let claim = if enabled {
            self.claim(settings.device, name.as_deref()).await
        } else {
            Ok(())
        };
        let enabled = enabled && claim.is_ok();
        let links = if enabled {
            let need_fetch = restore || self.session.lock().unwrap().team_projects.is_empty();
            if need_fetch {
                if let Some((http, backend, account)) = &self.server {
                    if let Ok(answer) = crate::backend::call(http, backend, account, "sharing", json!({"action":"teamProjects"})).await {
                        let parsed = parse_team_projects(&answer);
                        self.session.lock().unwrap().team_projects = parsed;
                    }
                }
            }
            self.session.lock().unwrap().team_projects.clone()
        } else {
            self.session.lock().unwrap().team_projects.clone()
        };
        let places = build_places(&local_projects, &links);
        let origin = self.server.as_ref().and_then(|(_, b, _)| public_origin(b));
        let policies = if owned {
            json!(wire_policies(&settings.policies, &places))
        } else {
            json!({})
        };
        let started = if owned { json!(wire_started(&settings.started)) } else { json!({}) };
        let mut params = json!({
            "enabled": enabled,
            "device": settings.device,
            "deviceName": name,
            "userId": user,
            "platform": host_platform(),
            "backendOrigin": origin,
            "places": places,
            "policies": policies,
            "started": started,
            "hostsPlanAgents": cfg!(target_os = "macos"),
            // A preference alone is not proof: only the helper's confirmation with the lid really closed (power.rs).
            "awakeWithLidClosed": self.lid_closed_awake.load(std::sync::atomic::Ordering::SeqCst),
            "restore": restore,
        });
        let oversized = params.to_string().len() > crate::rpc::MAXIMUM_LINE - 128;
        if oversized {
            params = json!({"enabled": false, "device": settings.device});
        }
        self.connection()?;
        let result = connection.request("host.configure", params, Some(RPC_LIMIT)).await;
        if !matches!(&result, Ok(value) if value["ok"] == true) {
            // A lost acknowledgement doesn't prove the engine rejected the configuration.
            // Fence further pickup, retaining the lock until disable is acknowledged or the child exits.
            if enabled && !oversized {
                let disable = connection
                    .request(
                        "host.configure",
                        json!({"enabled": false, "device": settings.device}),
                        Some(Duration::from_secs(3)),
                    )
                    .await;
                if matches!(disable, Ok(value) if value["ok"] == true) {
                    self.session.lock().unwrap().lock.take();
                }
            }
            return Err(result.err().unwrap_or_else(unavailable));
        }
        if !enabled || oversized {
            self.session.lock().unwrap().lock.take();
            if oversized {
                return Err(Failure::invalid("Hosting settings are too large."));
            }
        }
        claim
    }

    async fn refresh(&self, restore: bool) {
        if self.connection().is_ok() {
            if let Err(error) = self.configure(restore).await {
                if error.reason != "bridgeRunning" {
                    self.report(error);
                }
            }
        }
    }

    pub(crate) async fn projects_changed(&self) {
        let _change = self.changes.lock().await;
        self.refresh(false).await;
    }

    /// The team projects the last `teamProjects` answer named (a team thread is checked against them).
    pub fn team_projects(&self) -> Vec<TeamProjectLink> {
        self.session.lock().unwrap().team_projects.clone()
    }

    pub async fn set_team_projects(&self, links: Vec<TeamProjectLink>) {
        let _change = self.changes.lock().await;
        let changed = {
            let mut session = self.session.lock().unwrap();
            if session.team_projects == links {
                false
            } else {
                session.team_projects = links;
                true
            }
        };
        if changed && self.projects.host().is_sharing {
            self.refresh(false).await;
        }
    }

    pub(crate) async fn session_ended(&self) {
        let _change = self.changes.lock().await;
        // A new sign-in may already have replaced the expired session.
        if let Some((_, _, account)) = &self.server {
            if account.summary().await.signed_in {
                return;
            }
        }
        self.change_user(None, true).await;
    }

    /// The person signed out: beside hosting, the engine deletes what team requests were given.
    pub(crate) async fn signed_out(&self) {
        let _change = self.changes.lock().await;
        self.change_user(None, true).await;
    }

    /// Tells the engine who is signed in and whether memory passes may run. Who isn't known yet is left out.
    async fn configure_team(&self) -> Result<(), Failure> {
        let (connection, user, signed_out) = {
            let session = self.session.lock().unwrap();
            let Some(connection) = session.team_connection.clone() else {
                return Ok(());
            };
            (connection, session.user, session.signed_out)
        };
        let mut params = json!({ "memoryPass": self.projects.host().memory_pass });
        match user {
            Some(user) => params["userId"] = json!(user),
            None if signed_out => params["signedOut"] = json!(true),
            None => {}
        }
        connection.request("team.configure", params, Some(RPC_LIMIT)).await.map(|_| ())
    }

    pub(crate) async fn set_memory_pass(&self, on: bool) -> Result<(), Failure> {
        let _change = self.changes.lock().await;
        self.projects.update_host(|h| h.memory_pass = on)?;
        self.configure_team().await.map_err(|_| {
            Failure::new(
                "engineTimeout",
                "Saved, but the engine didn't answer. It applies when the engine starts again.",
            )
        })
    }

    pub(crate) async fn account_changed(&self, user: Option<Uuid>) {
        let _change = self.changes.lock().await;
        self.change_user(user, false).await;
    }

    async fn change_user(&self, user: Option<Uuid>, signed_out: bool) {
        {
            let mut session = self.session.lock().unwrap();
            session.user = user;
            session.signed_out = signed_out;
            session.takeover = false;
            session.state = Value::Null;
            session.team_projects.clear();
        }
        let _ = self.configure_team().await;
        self.refresh(true).await;
    }

    pub async fn set_sharing(&self, enabled: bool, takeover: bool, lid_preference: Option<bool>) -> Result<(), Failure> {
        let _change = self.changes.lock().await;
        if enabled {
            // Never configured, locked or leased where hosting is withheld.
            self.refuse_withheld(Feature::Hosting)?;
            self.connection()?;
            let user = self.session.lock().unwrap().user.ok_or_else(signed_out)?;
            if takeover {
                if !self.session.lock().unwrap().takeover {
                    return Err(Failure::invalid("No Bridge takeover is pending."));
                }
                platform::quit_bridge(self.bridge.as_ref(), Duration::from_secs(10)).await?;
            }
            self.projects.update_host(|h| {
                h.select_owner(user);
                h.is_sharing = true;
                if let Some(lid) = lid_preference {
                    h.awake_with_lid_closed = lid;
                }
            })?;
        } else {
            self.projects.update_host(|h| {
                h.is_sharing = false;
                if let Some(lid) = lid_preference {
                    h.awake_with_lid_closed = lid;
                }
            })?;
        }
        self.session.lock().unwrap().takeover = false;
        if !enabled && self.connection().is_err() {
            return Ok(());
        }
        let result = self.configure(false).await;
        if enabled && result.is_err() {
            self.projects.update_host(|h| h.is_sharing = false)?;
        }
        result
    }

    /// From power.rs when the helper's confirmation or the lid changes. While hosting, the engine is configured again so
    /// its next presence pass tells the team (`teamHostPower`); otherwise it's only kept for the next configuration.
    pub(crate) async fn set_awake_with_lid_closed(&self, awake: bool) {
        if self.lid_closed_awake.swap(awake, std::sync::atomic::Ordering::SeqCst) == awake {
            return;
        }
        let _change = self.changes.lock().await;
        let sharing = {
            let session = self.session.lock().unwrap();
            let settings = self.projects.host();
            session.connection.is_some() && session.user.is_some() && session.user == settings.owner && settings.is_sharing
        };
        if sharing {
            let _ = self.configure(false).await;
        }
    }

    pub(crate) async fn set_policy(&self, team: Uuid, policy: Value) -> Result<(), Failure> {
        let policy = parse_policy(policy)?;
        let _change = self.changes.lock().await;
        self.connection()?;
        let (user, team_projects) = {
            let session = self.session.lock().unwrap();
            (
                session.user.ok_or_else(signed_out)?,
                session
                    .team_projects
                    .iter()
                    .filter(|l| l.share == team)
                    .map(|l| l.project)
                    .collect::<Vec<_>>(),
            )
        };
        self.projects.update_host(|h| {
            h.select_owner(user);
            // Saving a team's policy in Settings replaces any stale per-project overrides for that team.
            for project in &team_projects {
                h.policies.remove(project);
            }
            h.policies.insert(team, policy);
        })?;
        self.configure(false).await
    }
}

fn matches_id(item: &Value, key: &str, id: Uuid) -> bool {
    let value = item.get(key).unwrap_or(item);
    value.get("id").unwrap_or(value).as_str().and_then(|s| s.parse::<Uuid>().ok()) == Some(id)
}

impl Host {
    fn require_known(&self, collection: &str, key: &str, id: Uuid, task: Option<Uuid>) -> Result<(), Failure> {
        Self::check_known(&self.session.lock().unwrap(), collection, key, id, task)
    }

    fn check_known(session: &Session, collection: &str, key: &str, id: Uuid, task: Option<Uuid>) -> Result<(), Failure> {
        if session.user.is_none() {
            return Err(signed_out());
        }
        if id.is_nil()
            || !session.state[collection].as_array().is_some_and(|items| {
                items
                    .iter()
                    .any(|v| matches_id(v, key, id) && task.is_none_or(|t| matches_id(v, "task", t)))
            })
        {
            return Err(Failure::invalid("That hosting item is no longer available."));
        }
        Ok(())
    }

    pub async fn decide(&self, request: Uuid, decision: &str) -> Result<(), Failure> {
        self.require_known("incoming", "request", request, None)?;
        if !matches!(decision, "accept" | "decline" | "alwaysAllow") {
            return Err(Failure::invalid("Unknown hosting decision."));
        }
        self.connection()?
            .request(
                "host.requestDecide",
                json!({"request":request,"decision":decision}),
                Some(RPC_LIMIT),
            )
            .await?;
        Ok(())
    }

    pub(crate) async fn task_action(&self, task: Uuid, action: &str, question: Option<Uuid>, answer: Option<&str>) -> Result<(), Failure> {
        self.require_known("tasks", "task", task, None)?;
        let mut params = json!({"task":task,"action":action});
        match (action, question, answer) {
            ("approvePlan" | "stop", None, None) => {}
            ("answer", Some(q), Some(a @ ("allowOnce" | "deny"))) => {
                self.require_known("questions", "question", q, Some(task))?;
                params["question"] = json!(q);
                params["answer"] = json!(a);
            }
            _ => return Err(Failure::invalid("Invalid hosted task action.")),
        }
        self.connection()?.request("host.taskAction", params, Some(RPC_LIMIT)).await?;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn observe_power(self: &Arc<Self>) {
        platform::observe_power(self);
    }

    #[cfg(any(target_os = "macos", test))]
    async fn power(&self, sleeping: bool) {
        let Ok(connection) = self.connection() else { return };
        if sleeping && self.session.lock().unwrap().move_v1 {
            // The renderer applies the person's preference. Never wait for consent or assume it on sleep.
            (self.emit)("host.willSleep".into(), json!({}));
        }
        let request = connection.request("host.sleep", json!({"sleeping":sleeping}), Some(SLEEP_LIMIT));
        if matches!(tokio::time::timeout(SLEEP_LIMIT, request).await, Ok(Ok(_))) && !sleeping {
            let _ = self.pass(true).await;
        }
    }

    pub(crate) async fn drain(&self, limit: Duration) {
        let device = self.projects.host().device;
        let connection = {
            let mut session = self.session.lock().unwrap();
            session.stopping = true;
            session.connection.clone()
        };
        if let Some(connection) = connection {
            // Don't change the stored sharing preference. Keep the lock through shutdown.
            let _ = tokio::time::timeout(
                limit,
                connection.request("host.configure", json!({"enabled":false,"device":device}), Some(limit)),
            )
            .await;
        }
    }

    pub async fn pass(&self, force: bool) -> Result<(), Failure> {
        self.connection()?
            .request("host.pass", json!({"force":force}), Some(RPC_LIMIT))
            .await?;
        Ok(())
    }

    pub async fn move_to_cloud(&self, task: Uuid, source_run: Uuid, include_conversation: bool, cap_milli: u32) -> Result<Value, Failure> {
        self.refuse_withheld(Feature::Move)?;
        self.require_known("tasks", "run", source_run, Some(task))?;
        if !(1..=1_000_000_000).contains(&cap_milli) {
            return Err(Failure::invalid("Choose a valid cloud run limit."));
        }
        let connection = self.connection()?;
        if !self.session.lock().unwrap().move_v1 {
            return Err(features::refusal(Feature::Move, Availability::Engine).expect("a refusal"));
        }
        let params = json!({"task": task, "sourceRun":source_run, "includeConversation": include_conversation, "capMilli": cap_milli});
        let reply = connection
            // Preparation and activation each have their own provider timeout. Keep listening
            // through the guard hold, signed upload and any activation reconciliation.
            .request("host.move", params, Some(Duration::from_secs(600)))
            .await
            .map_err(|failure| {
                if failure.reason == features::NOT_ON_WINDOWS || failure.message.contains(features::NOT_ON_WINDOWS) {
                    return features::normalize(failure, Feature::Move);
                }
                // Never forward raw server responses, transfer metadata or paths to the renderer.
                let reason = &failure.reason;
                let code = if (1..=64).contains(&reason.len()) && reason.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
                    reason
                } else {
                    "moveFailed"
                };
                Failure::new(code, "Vix Code couldn’t confirm the move to the cloud.")
            })?;
        let run = reply["run"]
            .as_str()
            .and_then(|s| Uuid::parse_str(s).ok())
            .filter(|id| !id.is_nil() && *id != source_run)
            .ok_or_else(|| Failure::new("moveUnconfirmed", "Vix Code couldn’t confirm the new cloud run."))?;
        Ok(json!({"run": run}))
    }

    pub async fn publish_preflight(&self, task: Uuid) -> Result<Value, Failure> {
        self.require_known("tasks", "task", task, None)?;
        self.connection()?
            .request("host.publishPreflight", json!({"task":task}), Some(RPC_LIMIT))
            .await
    }

    pub(crate) async fn result_action(&self, action: ResultAction, task: Uuid, run: Uuid) -> Result<Value, Failure> {
        // Pin the connection under the same lock as the capability and the engine's task list.
        let (connection, method) = {
            let session = self.session.lock().unwrap();
            Self::check_known(&session, "tasks", "run", run, Some(task))?;
            let method = match action {
                ResultAction::Share if session.share_review => "host.shareReview",
                ResultAction::Continue if session.continue_with_guidance => "host.continueWithGuidance",
                _ => return Err(result_failure("reviewUnavailable")),
            };
            if task.is_nil() || session.stopping {
                return Err(result_failure("reviewUnavailable"));
            }
            (session.connection.clone().ok_or_else(unavailable)?, method)
        };
        // Sharing may require several sequential backend calls and picture uploads.
        let answer = connection
            .request(method, json!({"task":task,"run":run}), Some(Duration::from_secs(120)))
            .await
            .map_err(|error| result_failure(&error.reason))?;
        let invalid = || result_failure("hostResultFailed");
        let id = |key: &str| {
            answer[key]
                .as_str()
                .and_then(|s| s.parse::<Uuid>().ok())
                .filter(|v| !v.is_nil())
                .ok_or_else(invalid)
        };
        match action {
            ResultAction::Share => Ok(json!({"board":id("board")?, "version":id("version")?})),
            ResultAction::Continue => {
                let next = id("run")?;
                if next == run {
                    return Err(invalid());
                }
                let attempt = answer["attempt"]
                    .as_u64()
                    .filter(|n| (1..=u32::MAX as u64).contains(n))
                    .ok_or_else(invalid)?;
                Ok(json!({"run":next,"attempt":attempt}))
            }
        }
    }

    /// The agent's final message for a run this computer hosts (`host.finalMessage`), as untrusted text for the
    /// renderer's safe Markdown only. Asked only for a task and run the engine's own state lists together, of an engine
    /// that offers it; the engine's other refusals are never forwarded as they are.
    pub async fn final_message(&self, task: Uuid, run: Uuid) -> Result<Value, Failure> {
        self.require_known("tasks", "run", run, Some(task))?;
        if !self.session.lock().unwrap().final_message_v1 {
            return Err(no_final_message());
        }
        let reply = self
            .connection()?
            .request("host.finalMessage", json!({"task":task,"run":run}), Some(RPC_LIMIT))
            .await
            .map_err(|failure| {
                if failure.reason == "messageUnavailable" {
                    no_final_message()
                } else {
                    Failure::new("messageFailed", "Vix Code couldn’t read the agent’s final message.")
                }
            })?;
        let text = reply["text"]
            .as_str()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .ok_or_else(no_final_message)?;
        Ok(json!({"text": text.chars().take(FINAL_MESSAGE_LIMIT).collect::<String>()}))
    }

    /// Launches a fixed interactive GitHub CLI recovery step in Terminal (`gh auth login --web` or `brew install gh`),
    /// using the remote host and protocol reported by the engine's `host.publishPreflight` — never webview text.
    pub(crate) async fn github_recovery(&self, task: Uuid, action: &str) -> Result<Value, Failure> {
        if !matches!(action, "signIn" | "installCli") {
            return Err(Failure::invalid("Unknown recovery action."));
        }
        let preflight = self.publish_preflight(task).await?;
        self.launch_recovery(&preflight, action)?;
        Ok(preflight)
    }

    /// Local review and hosting share the same launcher. The caller always supplies a fresh engine result.
    pub(crate) fn launch_recovery(&self, preflight: &Value, action: &str) -> Result<(), Failure> {
        let step = match action {
            "signIn" => platform::GitHubRecovery::SignIn {
                host: platform::validate_remote_host(preflight["remoteHost"].as_str()),
                uses_ssh: preflight["usesSSH"] == true,
            },
            "installCli" => platform::GitHubRecovery::InstallCli,
            _ => return Err(Failure::invalid("Unknown recovery action.")),
        };
        self.recovery.launch(&step)
    }
}

#[cfg(test)]
mod tests;
